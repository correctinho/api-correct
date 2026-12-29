import { ICronJob } from '../../../infra/cron/ICronJob';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { InvoiceStatus } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { ISlackProvider } from '../../../infra/providers/SlackProvider';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';

export interface MarkOverdueInvoicesResult {
    marked: number;
    total_amount_cents: number;
}

/**
 * Marca como VENCIDA (OVERDUE) a fatura PENDENTE cujo vencimento já passou e avisa os administradores.
 * O vencimento do sistema é uma referência interna (o boleto/Pix emitido à mão pode ter outra data e a data da
 * fatura pode ser ajustada pelo admin). A rotina não bloqueia nem cobra ninguém: só registra o status e alerta.
 * A mudança é condicional (`status = PENDING`), então repetir a rotina não avisa duas vezes sobre a mesma fatura.
 */
export class MarkOverdueInvoicesJob implements ICronJob {
    name = 'MarkOverdueInvoicesJob';
    // Diariamente às 06:30 UTC, depois da geração de faturas (06:00 UTC)
    schedule = '30 6 * * *';

    constructor(private slackProvider: Pick<ISlackProvider, 'sendInvoiceOverdueAlert'> = new AxiosSlackProvider()) {}

    async execute(params?: { now?: Date }): Promise<MarkOverdueInvoicesResult> {
        const now = params?.now ?? new Date();
        const late = await prismaClient.employerInvoice.findMany({
            where: { status: InvoiceStatus.PENDING, due_date: { lt: now } },
            include: { BusinessInfo: { select: { fantasy_name: true, timezone: true } } },
            orderBy: { due_date: 'asc' },
        });

        const marked: typeof late = [];
        for (const invoice of late) {
            const updated = await prismaClient.employerInvoice.updateMany({
                where: { uuid: invoice.uuid, status: InvoiceStatus.PENDING },
                data: { status: InvoiceStatus.OVERDUE },
            });
            if (updated.count > 0) marked.push(invoice);
        }

        const result: MarkOverdueInvoicesResult = {
            marked: marked.length,
            total_amount_cents: marked.reduce((sum, i) => sum + i.total_amount, 0),
        };

        if (marked.length > 0) {
            try {
                await this.slackProvider.sendInvoiceOverdueAlert(marked.map((i) => ({
                    companyName: i.BusinessInfo?.fantasy_name ?? 'Empresa',
                    referenceMonth: i.reference_month,
                    amountCents: i.total_amount,
                    dueDateLabel: formatInTimeZone(i.due_date, i.BusinessInfo?.timezone || 'America/Campo_Grande', 'dd/MM/yyyy'),
                })));
            } catch (err: any) {
                // O aviso é um extra: se o Slack falhar, o status já foi gravado.
                console.error(`[${this.name}] Falha ao avisar os administradores:`, err?.message);
            }
        }
        console.log(`[${this.name}] ${result.marked} fatura(s) marcada(s) como vencida(s).`);
        return result;
    }
}

export const markOverdueInvoicesJob = new MarkOverdueInvoicesJob();
