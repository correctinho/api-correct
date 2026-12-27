import { ICronJob } from '../../../infra/cron/ICronJob';
import { prismaClient } from '../../../infra/databases/prisma.config';

export interface ReleasePartnerCreditsResult {
    settled: number;
    skipped: number;
    failed: number;
    total_amount_cents: number;
}

/**
 * Libera para o saldo disponível da loja os créditos (vendas pós-pago e B2B) cuja data de acerto chegou.
 * Cada crédito é liquidado numa transação própria e de forma condicional (`status = PENDING`), então
 * rodar a rotina duas vezes ao mesmo tempo, ou repeti-la, nunca paga o mesmo crédito duas vezes.
 */
export class ReleasePartnerCreditsJob implements ICronJob {
    name = 'ReleasePartnerCreditsJob';
    // Diariamente às 07:00 UTC (depois do fechamento de faturas das 06:00 UTC)
    schedule = '0 7 * * *';

    private static readonly BATCH_SIZE = 500;
    private static readonly MAX_ROUNDS = 20;

    async execute(params?: { now?: Date }): Promise<ReleasePartnerCreditsResult> {
        const now = params?.now ?? new Date();
        const result: ReleasePartnerCreditsResult = { settled: 0, skipped: 0, failed: 0, total_amount_cents: 0 };

        // Repete em lotes até esvaziar (com teto de segurança), para um dia de muito vencimento não atrasar as lojas.
        // Créditos que falharam ficam de fora das próximas rodadas: não são repetidos nem ocupam o lote dos saudáveis.
        const failedUuids: string[] = [];
        for (let round = 0; round < ReleasePartnerCreditsJob.MAX_ROUNDS; round++) {
            const due = await prismaClient.partnerCredit.findMany({
                where: { status: 'PENDING', availability_date: { lte: now }, ...(failedUuids.length ? { uuid: { notIn: failedUuids } } : {}) },
                select: { uuid: true },
                orderBy: { availability_date: 'asc' },
                take: ReleasePartnerCreditsJob.BATCH_SIZE,
            });
            if (due.length === 0) break;
            await this.processBatch(due, now, result, failedUuids);
        }

        console.log(`[${this.name}] Liquidados: ${result.settled}, ignorados: ${result.skipped}, falhas: ${result.failed}, total: ${result.total_amount_cents} centavos.`);
        return result;
    }

    private async processBatch(due: { uuid: string }[], now: Date, result: ReleasePartnerCreditsResult, failedUuids: string[]): Promise<void> {
        for (const { uuid } of due) {
            try {
                const moved = await this.settleOne(uuid, now);
                if (moved === null) result.skipped++;
                else {
                    result.settled++;
                    result.total_amount_cents += moved;
                }
            } catch (err: any) {
                result.failed++;
                failedUuids.push(uuid);
                console.error(`[${this.name}] Falha ao liquidar o crédito ${uuid}:`, err?.message);
            }
        }
    }

    /** Devolve o valor movido, ou null se outro processo já havia liquidado/cancelado o crédito. */
    private async settleOne(creditUuid: string, now: Date): Promise<number | null> {
        return prismaClient.$transaction(async (tx) => {
            const claimed = await tx.partnerCredit.updateMany({
                where: { uuid: creditUuid, status: 'PENDING', availability_date: { lte: now } },
                data: { status: 'SETTLED' },
            });
            if (claimed.count === 0) return null;

            const credit = await tx.partnerCredit.findUniqueOrThrow({ where: { uuid: creditUuid } });
            const amount = credit.balance;

            if (amount > 0) {
                const account = await tx.businessAccount.update({
                    where: { uuid: credit.business_account_uuid },
                    data: { balance: { increment: amount } },
                });
                await tx.businessAccountHistory.create({
                    data: {
                        business_account_uuid: credit.business_account_uuid,
                        event_type: 'PAYMENT_RECEIVED',
                        amount,
                        balance_before: account.balance - amount,
                        balance_after: account.balance,
                        related_transaction_uuid: credit.original_transaction_uuid,
                    },
                });
                // O valor passou para o saldo disponível: o crédito fica zerado (o gasto anterior fica em spent_amount).
                await tx.partnerCredit.update({ where: { uuid: creditUuid }, data: { balance: 0 } });
            }
            return amount;
        });
    }
}

export const releasePartnerCreditsJob = new ReleasePartnerCreditsJob();
