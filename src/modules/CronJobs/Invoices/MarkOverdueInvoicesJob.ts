import { ICronJob } from '../../../infra/cron/ICronJob';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { InvoiceStatus } from '@prisma/client';
import { formatInTimeZone } from 'date-fns-tz';
import { ISlackProvider } from '../../../infra/providers/SlackProvider';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { IMailProvider } from '../../../infra/providers/MailProvider/models/IMailProvider';
import { MailProviderSelector } from '../../../infra/providers/MailProvider/MailProviderSelector';

export interface MarkOverdueInvoicesResult {
    marked: number;
    total_amount_cents: number;
    reminders_sent: number; // e-mails de lembrete enviados ao Financeiro das empresas
}

// Lembrete de fatura vencida: no primeiro dia (assim que ela vira vencida) e depois a cada 7 dias, enquanto não for paga.
const REMINDER_EVERY_MS = 7 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000; // 7 dias com 1 hora de folga para a rotina diária não escorregar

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

    constructor(
        private slackProvider: Pick<ISlackProvider, 'sendInvoiceOverdueAlert'> = new AxiosSlackProvider(),
        private mailProvider: IMailProvider = new MailProviderSelector(),
    ) {}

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
            reminders_sent: 0,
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
        result.reminders_sent = await this.sendReminders(now);
        console.log(`[${this.name}] ${result.marked} fatura(s) marcada(s) como vencida(s); ${result.reminders_sent} lembrete(s) enviado(s).`);
        return result;
    }

    /**
     * Manda por e-mail, ao administrador e a quem tem Financeiro na empresa, o lembrete de fatura vencida.
     * O envio é "reservado" antes (condicional no banco): rodar a rotina duas vezes no mesmo dia não manda e-mail em dobro.
     * Se nenhum e-mail sair, a reserva é desfeita e a próxima rodada tenta de novo.
     */
    private async sendReminders(now: Date): Promise<number> {
        const due = await prismaClient.employerInvoice.findMany({
            where: {
                status: InvoiceStatus.OVERDUE,
                OR: [{ overdue_reminded_at: null }, { overdue_reminded_at: { lt: new Date(now.getTime() - REMINDER_EVERY_MS) } }],
            },
            include: { BusinessInfo: { select: { fantasy_name: true, timezone: true } } },
        });

        let sent = 0;
        for (const invoice of due) {
            const claimed = await prismaClient.employerInvoice.updateMany({
                where: {
                    uuid: invoice.uuid,
                    status: InvoiceStatus.OVERDUE,
                    OR: [{ overdue_reminded_at: null }, { overdue_reminded_at: { lt: new Date(now.getTime() - REMINDER_EVERY_MS) } }],
                },
                data: { overdue_reminded_at: now },
            });
            if (claimed.count === 0) continue;

            const recipients = await prismaClient.businessUser.findMany({
                where: {
                    business_info_uuid: invoice.business_info_uuid,
                    status: 'active',
                    email: { not: null },
                    OR: [{ is_admin: true }, { permissions: { hasSome: ['finances', 'all'] } }],
                },
                select: { email: true },
            });

            let delivered = 0;
            const tz = invoice.BusinessInfo?.timezone || 'America/Campo_Grande';
            const subject = `Fatura de benefícios vencida (${invoice.reference_month})`;
            const body = this.reminderBody(invoice.BusinessInfo?.fantasy_name ?? 'sua empresa', invoice.reference_month, invoice.total_amount, formatInTimeZone(invoice.due_date, tz, 'dd/MM/yyyy'));
            for (const r of recipients) {
                try {
                    await this.mailProvider.sendMail({ to: r.email!, subject, body, from: { name: 'Correct', address: 'nao-responda@correct.com.br' } });
                    delivered++;
                } catch (err: any) {
                    console.error(`[${this.name}] Falha ao enviar lembrete da fatura ${invoice.uuid}:`, err?.message);
                }
            }
            if (delivered === 0) {
                // Nada saiu: devolve a reserva para a próxima rodada tentar de novo.
                await prismaClient.employerInvoice.updateMany({ where: { uuid: invoice.uuid, overdue_reminded_at: now }, data: { overdue_reminded_at: invoice.overdue_reminded_at } });
            }
            sent += delivered;
        }
        return sent;
    }

    private reminderBody(company: string, referenceMonth: string, amountCents: number, dueLabel: string): string {
        const brl = (amountCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
        const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
        return `<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #222;">
            <h2 style="color: #00043e;">Fatura de benefícios vencida</h2>
            <p>Olá! A fatura de benefícios de <strong>${esc(company)}</strong> referente a <strong>${esc(referenceMonth)}</strong>, no valor de <strong>${brl}</strong>, venceu em <strong>${dueLabel}</strong> e ainda consta como em aberto.</p>
            <p>Se você já pagou, envie o comprovante pelo painel do empregador (aba Faturas do benefício, botão "Enviar comprovante") para darmos baixa. Se ainda não pagou, regularize o quanto antes para evitar a suspensão das compras novas no benefício pós-pago dos seus colaboradores.</p>
            <p>Na mesma tela você consulta a fatura e baixa o relatório.</p>
            <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;">
            <p style="font-size: 12px; color: #777;">Este e-mail é automático. Em caso de dúvida, fale com a equipe da Correct.</p>
        </div>`;
    }
}

export const markOverdueInvoicesJob = new MarkOverdueInvoicesJob();
