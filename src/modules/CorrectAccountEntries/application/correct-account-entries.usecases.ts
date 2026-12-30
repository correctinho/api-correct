import { CorrectAccountEntry } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { todayBrt } from '../../CashReconciliation/application/cash-reconciliation.usecases';
import { MAX_AMOUNT_CENTS, MAX_DESCRIPTION_LENGTH, MIN_DESCRIPTION_LENGTH, REASON_LABELS, reasonsOf } from '../domain/entry.rules';
import { CorrectAccountEntriesPrismaRepository } from '../infra/correct-account-entries.prisma.repository';

const dateOnly = (d: Date) => d.toISOString().slice(0, 10);
const view = (e: CorrectAccountEntry, createdByName: string | null) => ({
  uuid: e.uuid, direction: e.direction, reason: e.reason, reason_label: REASON_LABELS[e.reason] ?? e.reason, amount_cents: e.amount,
  description: e.description, reference_date: dateOnly(e.reference_date), created_by: e.created_by, created_by_name: createdByName, created_at: e.created_at,
});

export class CorrectAccountEntriesUsecases {
  constructor(private repo: CorrectAccountEntriesPrismaRepository) {}

  async create(input: { admin_uuid: string; direction: string; reason: string; amount_cents: number; description: string; reference_date?: string; now?: Date }) {
    if (input.direction !== 'EXPENSE' && input.direction !== 'ENTRY') throw new CustomError('Informe se é saída (EXPENSE) ou entrada (ENTRY).', 400);
    if (!reasonsOf(input.direction).includes(input.reason)) throw new CustomError('Motivo inválido para este tipo de lançamento.', 400);
    const amount = input.amount_cents;
    if (!Number.isInteger(amount) || amount <= 0 || amount > MAX_AMOUNT_CENTS) throw new CustomError('Informe o valor em centavos (inteiro, maior que zero e até R$ 1.000.000,00).', 400);
    const description = (input.description ?? '').toString().trim();
    if (description.length < MIN_DESCRIPTION_LENGTH || description.length > MAX_DESCRIPTION_LENGTH) throw new CustomError(`Descreva o lançamento (de ${MIN_DESCRIPTION_LENGTH} a ${MAX_DESCRIPTION_LENGTH} caracteres).`, 400);
    const today = todayBrt(input.now ?? new Date());
    let ref = today;
    if (input.reference_date !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.reference_date)) throw new CustomError('Data inválida. Use AAAA-MM-DD.', 400);
      ref = new Date(`${input.reference_date}T00:00:00.000Z`);
      if (Number.isNaN(ref.getTime()) || dateOnly(ref) !== input.reference_date) throw new CustomError('Data inválida.', 400);
      if (ref.getTime() > today.getTime()) throw new CustomError('A data do lançamento não pode ser no futuro.', 400);
    }
    const created = await this.repo.create({ direction: input.direction, reason: input.reason as any, amount, description, reference_date: ref, created_by: input.admin_uuid });
    return view(created, await this.repo.adminName(created.created_by));
  }

  async list(input: { page?: number; limit?: number }) {
    const page = Number(input.page) > 0 ? Number(input.page) : 1;
    const limit = Math.min(Number(input.limit) > 0 ? Number(input.limit) : 20, 100);
    const { rows, count, admins } = await this.repo.list(page, limit);
    return { data: rows.map((r) => view(r, admins.get(r.created_by) ?? null)), meta: { total: count, page, limit, totalPages: Math.ceil(count / limit) } };
  }
}
