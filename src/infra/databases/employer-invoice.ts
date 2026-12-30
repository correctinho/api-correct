import { Prisma, PrismaClient } from '@prisma/client';
import { CustomError } from '../../errors/custom.error';
import { newDateF } from '../../utils/date';
import { DbTx } from './money-guards';
import { ensureCorrectWallet } from './correct-wallet';

// Fatura do empregador com "foto" das vendas cobradas (uma linha por venda).
// O total da fatura é sempre a soma das linhas, e as linhas nunca mudam depois de gravadas.

// As vendas guardam a data como 'AAAA-MM-DDTHH:mm:ss' no horário de Brasília, sem indicação de fuso.
export function parseStoredSaleDate(createdAt: string): Date {
    const hasZone = /[zZ]$|[+-]\d{2}:\d{2}$/.test(createdAt);
    return new Date(hasZone ? createdAt : `${createdAt}-03:00`);
}

export interface InvoiceLineData {
    transaction_uuid: string;
    user_info_uuid: string;
    employee_name: string;
    employee_document: string;
    employee_internal_code: string | null;
    item_name: string;
    store_name: string | null;
    sold_at: Date;
    amount: number; // centavos
}

/**
 * Vendas aprovadas de um benefício pós-pago do empregador no período. É a mesma regra da tela de consumo do RH:
 * carteira do empregador + benefício, status aprovado, data da venda dentro do período (texto no formato das vendas).
 */
export async function findInvoiceableSales(
    db: Pick<PrismaClient, 'transactions' | 'ecommerceOrderCustody'>,
    businessInfoUuid: string,
    itemUuid: string,
    startDate: string,
    endDate: string
): Promise<InvoiceLineData[]> {
    const sales = await db.transactions.findMany({
        where: {
            UserItem: { business_info_uuid: businessInfoUuid, item_uuid: itemUuid },
            created_at: { gte: startDate, lte: endDate },
            // 'pending' entra quando é pedido de e-commerce com o dinheiro retido (custódia HELD): o limite do colaborador
            // já foi usado na compra, e a venda só vira aprovada na entrega, às vezes depois do fechamento do ciclo.
            status: { in: ['success', 'pending'] },
        },
        orderBy: [{ created_at: 'asc' }, { uuid: 'asc' }],
        select: {
            uuid: true,
            status: true,
            net_price: true,
            created_at: true,
            BusinessInfo: { select: { fantasy_name: true } },
            UserItem: {
                select: {
                    user_info_uuid: true,
                    item_name: true,
                    UserInfo: {
                        select: {
                            full_name: true,
                            document: true,
                            Employee: { where: { business_info_uuid: businessInfoUuid }, select: { company_internal_code: true }, take: 1 },
                        },
                    },
                },
            },
        },
    });

    const pendingUuids = sales.filter((s) => s.status === 'pending').map((s) => s.uuid);
    const held = new Set(
        pendingUuids.length === 0 ? [] : (await db.ecommerceOrderCustody.findMany({
            where: { transaction_uuid: { in: pendingUuids }, status: 'HELD' },
            select: { transaction_uuid: true },
        })).map((c) => c.transaction_uuid)
    );

    const lines: InvoiceLineData[] = [];
    for (const sale of sales) {
        if (sale.status === 'pending' && !held.has(sale.uuid)) continue; // pendente sem dinheiro retido: o limite não foi usado
        const user = sale.UserItem?.UserInfo;
        if (!user?.document || !(sale.net_price > 0)) continue; // sem colaborador identificado não há a quem cobrar
        lines.push({
            transaction_uuid: sale.uuid,
            user_info_uuid: sale.UserItem!.user_info_uuid,
            employee_name: user.full_name || 'Desconhecido',
            employee_document: user.document,
            employee_internal_code: user.Employee?.[0]?.company_internal_code ?? null,
            item_name: sale.UserItem!.item_name,
            store_name: sale.BusinessInfo?.fantasy_name ?? null,
            sold_at: parseStoredSaleDate(sale.created_at),
            amount: sale.net_price,
        });
    }
    return lines;
}

export interface NewInvoiceData {
    business_info_uuid: string;
    reference_month: string;
    cycle_start_date: Date;
    cycle_end_date: Date;
    due_date: Date;
}

/**
 * Cria a fatura do ciclo junto com as linhas, em uma transação serializada por empregador:
 * duas execuções simultâneas não criam fatura repetida. Se a fatura do ciclo já existe, não faz nada.
 * Venda que já foi cobrada em outra fatura nunca é cobrada de novo.
 */
export async function createInvoiceWithLines(db: PrismaClient, data: NewInvoiceData, allLines: InvoiceLineData[]) {
    let lines = allLines;
    return db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`employer-invoice:${data.business_info_uuid}`}))`;

        const existing = await tx.employerInvoice.findFirst({
            where: { business_info_uuid: data.business_info_uuid, reference_month: data.reference_month, cycle_start_date: data.cycle_start_date },
            select: { uuid: true },
        });
        if (existing) return { created: false as const, invoiceUuid: existing.uuid, totalAmount: 0, lineCount: 0, skippedAlreadyBilled: 0 };

        // Corrida com o estorno: vendas lidas antes do lock podem já ter sido estornadas. Trava as linhas das vendas
        // (o estorno também as atualiza) e só cobra as que continuam aprovadas ou retidas em pedido ativo.
        const stillApproved = new Set(
            (await tx.$queryRaw<{ uuid: string }[]>(
                Prisma.sql`SELECT uuid FROM transactions WHERE uuid IN (${Prisma.join(lines.length ? lines.map((l) => l.transaction_uuid) : [''])}) AND (status = 'success' OR (status = 'pending' AND EXISTS (SELECT 1 FROM ecommerce_order_custody c WHERE c.transaction_uuid = transactions.uuid AND c.status = 'HELD'))) FOR UPDATE`
            )).map((r) => r.uuid)
        );
        lines = lines.filter((l) => stillApproved.has(l.transaction_uuid));

        const alreadyBilled = new Set(
            (await tx.employerInvoiceLine.findMany({
                where: { transaction_uuid: { in: lines.map((l) => l.transaction_uuid) } },
                select: { transaction_uuid: true },
            })).map((l) => l.transaction_uuid)
        );
        const toBill = lines.filter((l) => !alreadyBilled.has(l.transaction_uuid));
        const totalAmount = toBill.reduce((sum, l) => sum + l.amount, 0);
        if (toBill.length === 0 || totalAmount <= 0) {
            return { created: false as const, invoiceUuid: null, totalAmount: 0, lineCount: 0, skippedAlreadyBilled: alreadyBilled.size };
        }

        const invoice = await tx.employerInvoice.create({
            data: { ...data, total_amount: totalAmount, status: 'PENDING' },
            select: { uuid: true },
        });
        await tx.employerInvoiceLine.createMany({ data: toBill.map((l) => ({ ...l, invoice_uuid: invoice.uuid })) });

        // Conferência: o total da fatura precisa ser exatamente a soma das linhas gravadas.
        const saved = await tx.employerInvoiceLine.aggregate({ where: { invoice_uuid: invoice.uuid }, _sum: { amount: true } });
        if ((saved._sum.amount ?? 0) !== totalAmount) {
            throw new CustomError('Total da fatura diferente da soma das linhas. Fatura não criada.', 500);
        }
        return { created: true as const, invoiceUuid: invoice.uuid, totalAmount, lineCount: toBill.length, skippedAlreadyBilled: alreadyBilled.size };
    });
}

/** Linha da fatura que cobrou esta venda (se a venda já foi faturada). */
export function findInvoiceLineForSale(tx: DbTx, transactionUuid: string) {
    return tx.employerInvoiceLine.findUnique({ where: { transaction_uuid: transactionUuid } });
}

/**
 * Venda já cobrada em fatura e estornada depois: o valor volta na carteira Correct do colaborador, com extrato,
 * a linha da fatura é marcada como estornada e a fatura não muda.
 */
export async function refundInvoicedSaleToCorrectWallet(
    tx: DbTx,
    params: { userInfoUuid: string; transactionUuid: string; invoiceLineUuid: string; amount: number }
): Promise<void> {
    // Protege contra devolução repetida: só quem marca a linha primeiro (ainda sem estorno) credita.
    const marked = await tx.employerInvoiceLine.updateMany({
        where: { uuid: params.invoiceLineUuid, refunded_at: null },
        data: { refunded_at: new Date(), refunded_amount: params.amount },
    });
    if (marked.count === 0) throw new CustomError('Esta venda já foi estornada.', 409);

    // O valor nunca se perde: sem carteira Correct, ela é criada.
    const wallet = await ensureCorrectWallet(tx, params.userInfoUuid);

    const after = (await tx.userItem.update({
        where: { uuid: wallet.uuid },
        data: { balance: { increment: params.amount } },
        select: { balance: true },
    })).balance;
    await tx.userItemHistory.create({
        data: {
            user_item_uuid: wallet.uuid,
            event_type: 'REFUND_RECEIVED',
            amount: params.amount,
            balance_before: after - params.amount,
            balance_after: after,
            related_transaction_uuid: params.transactionUuid,
        },
    });
}
