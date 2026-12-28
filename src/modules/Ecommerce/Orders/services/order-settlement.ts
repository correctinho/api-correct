import { findInvoiceLineForSale, refundInvoicedSaleToCorrectWallet } from '../../../../infra/databases/employer-invoice';
import { EcommerceOrderStatus, Prisma } from '@prisma/client';
import { CustomError } from '../../../../errors/custom.error';
import { newDateF } from '../../../../utils/date';
import { postPaidSettlementDate } from '../../../../infra/databases/money-guards';

/**
 * Liquidação dos pedidos com entrega (dinheiro em custódia).
 *
 * Na compra, o valor sai do usuário e fica "em trânsito" (linha HELD em ecommerce_order_custody).
 * - release: entrega finalizada, o dinheiro é repassado (parceiro, plataforma, Muralha, cashback do usuário).
 * - refund: pedido cancelado, o dinheiro volta inteiro para o usuário.
 *
 * As duas funções rodam dentro de uma transação do chamador e são idempotentes: a linha de custódia só sai
 * de HELD uma vez (a mudança é feita com updateMany condicional, que serializa chamadas simultâneas).
 */

export type CancelReason =
    | 'STORE_REJECTED'
    | 'STORE_TIMEOUT'
    | 'PREPARATION_TIMEOUT'
    | 'DELIVERY_CANCELLED'
    | 'NO_DRIVER_ACCEPTED'
    | 'DISPATCH_FAILED';

export type SettlementResult = 'DONE' | 'NO_CUSTODY' | 'ALREADY_RELEASED' | 'ALREADY_REFUNDED' | 'NOT_ALLOWED';

/** Lançado para desfazer a transação quando o pedido mudou de status entre a leitura e o estorno. */
export class OrderStatusChangedError extends Error {}

type Tx = Prisma.TransactionClient;

async function claimCustody(tx: Tx, orderUuid: string, to: 'RELEASED' | 'REFUNDED') {
    const custody = await tx.ecommerceOrderCustody.findUnique({ where: { ecommerce_order_uuid: orderUuid } });
    if (!custody) return { result: 'NO_CUSTODY' as SettlementResult };

    const claimed = await tx.ecommerceOrderCustody.updateMany({
        where: { uuid: custody.uuid, status: 'HELD' },
        data: to === 'RELEASED' ? { status: 'RELEASED', released_at: new Date() } : { status: 'REFUNDED', refunded_at: new Date() },
    });
    if (claimed.count === 0) {
        const current = await tx.ecommerceOrderCustody.findUnique({ where: { uuid: custody.uuid } });
        return { result: (current!.status === 'RELEASED' ? 'ALREADY_RELEASED' : 'ALREADY_REFUNDED') as SettlementResult };
    }
    return { result: 'DONE' as SettlementResult, custody };
}

/** Entrega finalizada: repassa o dinheiro que estava em custódia. */
export async function releaseOrderFunds(tx: Tx, orderUuid: string): Promise<SettlementResult> {
    const claim = await claimCustody(tx, orderUuid, 'RELEASED');
    if (claim.result !== 'DONE') return claim.result;
    const custody = claim.custody!;

    const order = await tx.ecommerceOrder.findUniqueOrThrow({ where: { uuid: orderUuid } });
    const transaction = await tx.transactions.findUniqueOrThrow({ where: { uuid: custody.transaction_uuid } });
    const payerItem = await tx.userItem.findUniqueOrThrow({
        where: { uuid: custody.user_item_uuid },
        include: { Item: { select: { item_category: true } } },
    });

    // Frete: vai para a conta da Muralha, só agora que a entrega foi concluída.
    const freight = order.freight_amount;
    if (freight > 0) {
        const muralhaAccountId = process.env.MURALHA_ACCOUNT_UUID;
        if (!muralhaAccountId) throw new CustomError('MURALHA_ACCOUNT_UUID não configurada.', 500);
        await creditBusinessAccount(tx, muralhaAccountId, freight, transaction.uuid);
    }

    // Parceiro: pré-pago entra direto na conta; pós-pago vira crédito pendente até o fechamento do ciclo.
    const partnerAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: order.business_info_uuid },
        select: { uuid: true },
    });
    if (!partnerAccount) throw new CustomError('Conta do parceiro não encontrada.', 404);
    const partnerAmount = transaction.partner_credit_amount;
    if (payerItem.Item.item_category === 'pre_pago') {
        await creditBusinessAccount(tx, partnerAccount.uuid, partnerAmount, transaction.uuid);
    } else {
        await tx.partnerCredit.create({
            data: {
                business_account_uuid: partnerAccount.uuid,
                original_transaction_uuid: transaction.uuid,
                balance: partnerAmount,
                spent_amount: 0,
                status: 'PENDING',
                // Data-base: a compra (não a entrega), com o dia de corte e o fuso do empregador do benefício.
                availability_date: await postPaidSettlementDate(tx, custody.user_item_uuid, order.created_at),
            },
        });
    }

    // Plataforma: taxa líquida.
    const platformAmount = transaction.platform_net_fee_amount ?? 0;
    const correctAccount = await tx.correctAccount.findFirst({ select: { uuid: true, balance: true } });
    if (!correctAccount) throw new CustomError('Conta da plataforma não encontrada.', 500);
    await tx.correctAccount.update({ where: { uuid: correctAccount.uuid }, data: { balance: { increment: platformAmount } } });
    await tx.correctAccountHistory.create({
        data: {
            correct_account_uuid: correctAccount.uuid,
            event_type: 'PLATFORM_FEE_COLLECTED',
            amount: platformAmount,
            balance_before: correctAccount.balance,
            balance_after: correctAccount.balance + platformAmount,
            related_transaction_uuid: transaction.uuid,
        },
    });

    // Cashback do usuário (carteira "Correct").
    const cashback = transaction.cashback;
    if (cashback > 0) {
        const correctItem = await tx.userItem.findFirst({
            where: { user_info_uuid: order.user_info_uuid, item_name: 'Correct' },
            select: { uuid: true, balance: true },
        });
        if (!correctItem) throw new CustomError('Carteira de cashback não encontrada.', 404);
        await tx.userItem.update({ where: { uuid: correctItem.uuid }, data: { balance: { increment: cashback } } });
        await tx.userItemHistory.create({
            data: {
                user_item_uuid: correctItem.uuid,
                event_type: 'CASHBACK_RECEIVED',
                amount: cashback,
                balance_before: correctItem.balance,
                balance_after: correctItem.balance + cashback,
                related_transaction_uuid: transaction.uuid,
            },
        });
    }

    const now = newDateF(new Date());
    await tx.transactions.update({ where: { uuid: transaction.uuid }, data: { status: 'success', paid_at: now, updated_at: now } });
    await tx.ecommerceOrder.update({ where: { uuid: orderUuid }, data: { status: 'DELIVERED' } });
    return 'DONE';
}

/** Pedido cancelado: devolve tudo ao usuário, repõe o estoque e fecha o pedido. */
export async function refundOrder(
    tx: Tx,
    orderUuid: string,
    reason: CancelReason,
    onlyIfStatusIn?: EcommerceOrderStatus[],
    /** Condição extra conferida junto com o status (ex.: o entregador ainda não foi chamado). */
    extraWhere?: Prisma.EcommerceOrderWhereInput,
): Promise<SettlementResult> {
    const claim = await claimCustody(tx, orderUuid, 'REFUNDED');
    if (claim.result !== 'DONE') return claim.result;
    const custody = claim.custody!;

    // Trava a linha do pedido e confere o status que o chamador viu. Se a loja confirmou no meio do caminho
    // (ou o contrário), o estorno é desfeito por inteiro.
    if (onlyIfStatusIn) {
        const guard = await tx.ecommerceOrder.updateMany({ where: { uuid: orderUuid, status: { in: onlyIfStatusIn }, ...(extraWhere ?? {}) }, data: { status: 'CANCELED' } });
        if (guard.count === 0) throw new OrderStatusChangedError();
    }

    const payerItem = await tx.userItem.findUniqueOrThrow({ where: { uuid: custody.user_item_uuid }, select: { balance: true, user_info_uuid: true } });
    // Compra pós-pago que já entrou em fatura do empregador: o valor volta ao colaborador na carteira Correct (com extrato),
    // a fatura não muda e o limite (já renovado) não é mexido.
    const invoiceLine = await findInvoiceLineForSale(tx, custody.transaction_uuid);
    if (invoiceLine) {
        await refundInvoicedSaleToCorrectWallet(tx, {
            userInfoUuid: payerItem.user_info_uuid,
            transactionUuid: custody.transaction_uuid,
            invoiceLineUuid: invoiceLine.uuid,
            amount: custody.amount_held,
        });
    } else {
        await tx.userItem.update({ where: { uuid: custody.user_item_uuid }, data: { balance: { increment: custody.amount_held } } });
        await tx.userItemHistory.create({
            data: {
                user_item_uuid: custody.user_item_uuid,
                event_type: 'REFUND_RECEIVED',
                amount: custody.amount_held,
                balance_before: payerItem.balance,
                balance_after: payerItem.balance + custody.amount_held,
                related_transaction_uuid: custody.transaction_uuid,
            },
        });
    }

    const items = await tx.ecommerceOrderItem.findMany({ where: { ecommerce_order_uuid: orderUuid } });
    for (const item of items) {
        await tx.products.update({ where: { uuid: item.product_uuid }, data: { stock: { increment: item.quantity } } });
    }

    const now = newDateF(new Date());
    await tx.transactions.update({ where: { uuid: custody.transaction_uuid }, data: { status: 'cancelled', updated_at: now } });
    await tx.delivery.updateMany({ where: { ecommerce_order_uuid: orderUuid }, data: { status: 'CANCELLED' } });
    await tx.ecommerceOrder.update({
        where: { uuid: orderUuid },
        data: { status: 'CANCELED', canceled_at: new Date(), cancel_reason: reason },
    });
    return 'DONE';
}

async function creditBusinessAccount(tx: Tx, accountUuid: string, amount: number, transactionUuid: string) {
    const account = await tx.businessAccount.findUnique({ where: { uuid: accountUuid }, select: { balance: true } });
    if (!account) throw new CustomError('Conta de negócio não encontrada.', 404);
    await tx.businessAccount.update({ where: { uuid: accountUuid }, data: { balance: { increment: amount } } });
    await tx.businessAccountHistory.create({
        data: {
            business_account_uuid: accountUuid,
            event_type: 'PAYMENT_RECEIVED',
            amount,
            balance_before: account.balance,
            balance_after: account.balance + amount,
            related_transaction_uuid: transactionUuid,
        },
    });
}
