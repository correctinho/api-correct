import { CashReconciliation } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { ISlackProvider } from '../../../infra/providers/SlackProvider';
import { startOfDayBrt } from '../../Withdrawals/domain/withdrawal.rules';
import { CashReconciliationPrismaRepository } from '../infra/cash-reconciliation.prisma.repository';

const MAX_BANK_BALANCE_CENTS = 100_000_000_000; // R$ 1 bilhão: trava contra erro de digitação
const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Data de hoje em Brasília, como Date à meia-noite UTC (é assim que o Postgres guarda um campo DATE). */
export function todayBrt(now: Date): Date {
  const start = startOfDayBrt(now); // 03:00 UTC do dia de Brasília
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()));
}

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
/**
 * Cobertura = saldo do banco - o que se deve a terceiros (usuários, parceiros, saques e pedidos em trânsito, já descontado o pós-pago a receber).
 * É o saldo esperado sem a conta da Correct (receita da empresa). Negativa = o banco não cobre o que é de terceiros.
 */
export const coverageOf = (c: Pick<CashReconciliation, 'bank_balance' | 'expected_balance' | 'breakdown'>): number =>
  c.bank_balance - (c.expected_balance - Number((c.breakdown as any)?.correct_account ?? 0));

const view = (c: CashReconciliation, admins?: Map<string, string>) => ({
  uuid: c.uuid, reference_date: dateOnly(c.reference_date), bank_balance_cents: c.bank_balance, expected_balance_cents: c.expected_balance,
  difference_cents: c.difference, coverage_cents: coverageOf(c), status: c.difference === 0 ? 'OK' : c.note ? 'EXPLAINED' : 'DIFFERENCE',
  breakdown: c.breakdown, checked_by: c.checked_by, checked_by_name: admins?.get(c.checked_by) ?? null, created_at: c.created_at,
  note: c.note, explained_by_name: c.explained_by ? admins?.get(c.explained_by) ?? null : null, explained_at: c.explained_at,
});

export class CashReconciliationUsecases {
  constructor(private repo: CashReconciliationPrismaRepository, private slack: ISlackProvider) {}

  /** O financeiro informa o saldo do banco; o sistema compara com o saldo esperado e guarda o resultado. */
  async create(input: { admin_uuid: string; reference_date?: string; bank_balance_cents: number; now?: Date }) {
    const now = input.now ?? new Date();
    const bank = input.bank_balance_cents;
    if (!Number.isInteger(bank) || bank < 0 || bank > MAX_BANK_BALANCE_CENTS) throw new CustomError('Informe o saldo do banco em centavos (número inteiro, zero ou mais).', 400);
    const today = todayBrt(now);
    let ref = today;
    if (input.reference_date !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.reference_date)) throw new CustomError('Data inválida. Use AAAA-MM-DD.', 400);
      ref = new Date(`${input.reference_date}T00:00:00.000Z`);
      if (Number.isNaN(ref.getTime()) || dateOnly(ref) !== input.reference_date) throw new CustomError('Data inválida.', 400);
      if (ref.getTime() > today.getTime()) throw new CustomError('A data da conferência não pode ser no futuro.', 400);
    }
    const created = await this.repo.create({ reference_date: ref, bank_balance: bank, checked_by: input.admin_uuid });
    const coverage = coverageOf(created);
    if (created.difference !== 0 || coverage < 0) {
      const uncovered = coverage < 0 ? `🚨 *O BANCO NÃO COBRE O QUE É DE USUÁRIOS E PARCEIROS: faltam ${brl(-coverage)}.*\n\n` : '';
      const msg = `${uncovered}⚠️ *Conferência de caixa ${created.difference !== 0 ? 'com diferença' : 'sem diferença, mas com cobertura negativa'}!*\n\n*Dia:* ${dateOnly(ref)}\n*Saldo no banco:* ${brl(bank)}\n*Saldo esperado pelo sistema:* ${brl(created.expected_balance)}\n*Diferença:* ${brl(created.difference)} (${created.difference > 0 ? 'sobra no banco' : created.difference < 0 ? 'falta no banco' : 'fechou'})\n*Cobertura (banco − o que é de terceiros):* ${brl(coverage)}\n\n*Ação:* abra Caixa no painel admin, veja as parcelas e registre a explicação.`;
      await this.slack.sendMessage(process.env.SLACK_WEBHOOK_ALERTA_ADMINISTRATIVOS || '', msg).catch((e: any) => console.error('[CashReconciliation] Slack falhou:', e?.message));
    }
    return view(created, await this.repo.adminNames([created.checked_by]));
  }

  async explain(input: { uuid: string; admin_uuid: string; note: string; now?: Date }) {
    const note = (input.note ?? '').toString().trim();
    if (note.length < 10 || note.length > 500) throw new CustomError('Explique a diferença (de 10 a 500 caracteres).', 400);
    const c = await this.repo.explain(input.uuid, input.admin_uuid, note, input.now ?? new Date());
    return view(c, await this.repo.adminNames([c.checked_by, c.explained_by]));
  }

  async list(input: { page?: number; limit?: number; now?: Date }) {
    const page = Number(input.page) > 0 ? Number(input.page) : 1;
    const limit = Math.min(Number(input.limit) > 0 ? Number(input.limit) : 20, 100);
    const today = todayBrt(input.now ?? new Date());
    const { rows, count, doneToday, admins } = await this.repo.list(page, limit, today);
    return { data: rows.map((r) => view(r, admins)), meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) }, today: { date: dateOnly(today), done: doneToday } };
  }
}
