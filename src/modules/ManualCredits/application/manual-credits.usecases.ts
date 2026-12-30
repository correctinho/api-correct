import { ManualCreditStatus } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { IPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/push-notification.provider';
import { ManualCreditsPrismaRepository } from '../infra/manual-credits.prisma.repository';
import { APPROVAL_THRESHOLD_CENTS, MANUAL_CREDIT_REASONS, MAX_AMOUNT_CENTS, MAX_DESCRIPTION_LENGTH, MIN_DESCRIPTION_LENGTH, REASON_LABELS } from '../domain/manual-credit.rules';

const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

const view = (c: any) => ({
  uuid: c.uuid, user_info_uuid: c.user_info_uuid, amount_cents: c.amount, reason: c.reason, reason_label: REASON_LABELS[c.reason as keyof typeof REASON_LABELS],
  description: c.description, status: c.status, created_by: c.created_by, created_at: c.created_at,
  decided_by: c.decided_by, decided_at: c.decided_at, reject_reason: c.reject_reason, completed_at: c.completed_at,
});

/** O usuário é avisado no app quando o crédito conclui. O aviso é um extra: se falhar, o crédito continua valendo. */
async function notifyUser(push: IPushNotificationProvider, userInfoUuid: string, amount: number) {
  try {
    await push.sendPushNotification({ userIds: [userInfoUuid], title: 'Você recebeu um crédito', message: `Você recebeu ${brl(amount)} da Correct na sua carteira.` });
  } catch (e: any) {
    console.error('[ManualCredit] push falhou:', e?.message);
  }
}

export class ManualCreditsUsecases {
  constructor(private repo: ManualCreditsPrismaRepository, private push: IPushNotificationProvider) {}

  /** Até o teto o crédito é feito na hora; acima dele fica aguardando outro administrador. */
  async create(input: { admin_uuid: string; user_info_uuid: string; amount_cents: number; reason: string; description: string; now?: Date }) {
    const { amount_cents: amount } = input;
    if (!Number.isInteger(amount) || amount <= 0) throw new CustomError('O valor deve ser maior que zero (em centavos, número inteiro).', 400);
    if (amount > MAX_AMOUNT_CENTS) throw new CustomError('Valor acima do máximo permitido (R$ 1.000.000,00).', 400);
    if (!(MANUAL_CREDIT_REASONS as readonly string[]).includes(input.reason)) throw new CustomError('Escolha um motivo da lista.', 400);
    const description = (input.description ?? '').toString().trim();
    if (description.length < MIN_DESCRIPTION_LENGTH || description.length > MAX_DESCRIPTION_LENGTH) {
      throw new CustomError(`Descreva o motivo (de ${MIN_DESCRIPTION_LENGTH} a ${MAX_DESCRIPTION_LENGTH} caracteres), por exemplo a referência do repasse.`, 400);
    }
    if (!input.user_info_uuid) throw new CustomError('Informe o usuário.', 400);

    const data = { user_info_uuid: input.user_info_uuid, amount, reason: input.reason as any, description, created_by: input.admin_uuid };
    if (amount > APPROVAL_THRESHOLD_CENTS) return view(await this.repo.createPending(data));
    const credit = await this.repo.createAndComplete(data, input.now ?? new Date());
    await notifyUser(this.push, credit.user_info_uuid, credit.amount);
    return view(credit);
  }

  async approve(input: { uuid: string; admin_uuid: string; now?: Date }) {
    const credit = await this.repo.approve(input.uuid, input.admin_uuid, input.now ?? new Date());
    await notifyUser(this.push, credit.user_info_uuid, credit.amount);
    return view(credit);
  }

  async reject(input: { uuid: string; admin_uuid: string; reason: string; now?: Date }) {
    const reason = (input.reason ?? '').toString().trim();
    if (reason.length < 5 || reason.length > 300) throw new CustomError('Informe o motivo da recusa (de 5 a 300 caracteres).', 400);
    return view(await this.repo.reject(input.uuid, input.admin_uuid, reason, input.now ?? new Date()));
  }

  async list(input: { admin_uuid: string; status?: string; page?: number; limit?: number }) {
    const status = input.status as ManualCreditStatus | undefined;
    if (status && !['PENDING_APPROVAL', 'COMPLETED', 'REJECTED'].includes(status)) throw new CustomError('Status inválido.', 400);
    const page = Number(input.page) > 0 ? Number(input.page) : 1;
    const limit = Math.min(Number(input.limit) > 0 ? Number(input.limit) : 20, 100);
    const { rows, count, admins, users } = await this.repo.list({ status, page, limit });
    return {
      data: rows.map((r) => ({
        ...view(r),
        user_name: users.get(r.user_info_uuid)?.full_name ?? null,
        user_document: users.get(r.user_info_uuid)?.document ?? null,
        created_by_me: r.created_by === input.admin_uuid, // a tela não mostra "Aprovar" para quem pediu
        created_by_name: admins.get(r.created_by) ?? null,
        decided_by_name: r.decided_by ? admins.get(r.decided_by) ?? null : null,
      })),
      meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) },
    };
  }

  /** Relatório mensal (AAAA-MM) dos créditos concluídos, por administrador, para o financeiro conferir. */
  async monthlyReport(month: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? '')) throw new CustomError('Informe o mês no formato AAAA-MM.', 400);
    const [y, m] = month.split('-').map(Number);
    const { rows, admins } = await this.repo.completedBetween(new Date(Date.UTC(y, m - 1, 1)), new Date(Date.UTC(y, m, 1)));
    const byAdmin = new Map<string, { admin_uuid: string; admin_name: string | null; count: number; total_cents: number }>();
    for (const r of rows) {
      const cur = byAdmin.get(r.created_by) ?? { admin_uuid: r.created_by, admin_name: admins.get(r.created_by) ?? null, count: 0, total_cents: 0 };
      cur.count += 1;
      cur.total_cents += r.amount;
      byAdmin.set(r.created_by, cur);
    }
    return {
      month,
      total_count: rows.length,
      total_cents: rows.reduce((s, r) => s + r.amount, 0),
      by_admin: [...byAdmin.values()],
      credits: rows.map((r) => ({ ...view(r), created_by_name: admins.get(r.created_by) ?? null })),
    };
  }

  /** Mesmo relatório em CSV (separador ponto e vírgula, valores em reais) para abrir no Excel. */
  async monthlyReportCsv(month: string) {
    const rep = await this.monthlyReport(month);
    // Texto que começa com = + - @ viraria fórmula no Excel: prefixa com apóstrofo.
    const esc = (v: any) => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; };
    const head = ['Data', 'Administrador', 'Usuário (uuid)', 'Valor (R$)', 'Motivo', 'Descrição', 'Aprovado por (uuid)'];
    const lines = rep.credits.map((c) => [new Date(c.completed_at as any).toISOString(), c.created_by_name ?? c.created_by, c.user_info_uuid, (c.amount_cents / 100).toFixed(2).replace('.', ','), c.reason_label, c.description, c.decided_by ?? ''].map(esc).join(';'));
    return '\uFEFF' + [head.map(esc).join(';'), ...lines].join('\r\n');
  }
}
