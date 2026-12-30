import { CashReconciliation } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { computeExpectedBalance } from '../domain/expected-balance';

export class CashReconciliationPrismaRepository {
  /** Calcula o saldo esperado e grava a conferência na mesma transação (as parcelas e o registro são do mesmo instante). */
  create(input: { reference_date: Date; bank_balance: number; checked_by: string }): Promise<CashReconciliation> {
    return prismaClient.$transaction(async (tx) => {
      const breakdown = await computeExpectedBalance(tx);
      return tx.cashReconciliation.create({
        data: {
          reference_date: input.reference_date, bank_balance: input.bank_balance, expected_balance: breakdown.expected_balance,
          difference: input.bank_balance - breakdown.expected_balance, breakdown: breakdown as any, checked_by: input.checked_by,
        },
      });
    }, { isolationLevel: 'RepeatableRead' });
  }

  /** Acrescenta a explicação, uma única vez e só se houver diferença. */
  async explain(uuid: string, admin_uuid: string, note: string, now: Date): Promise<CashReconciliation> {
    const r = await prismaClient.cashReconciliation.updateMany({
      where: { uuid, difference: { not: 0 }, note: null },
      data: { note, explained_by: admin_uuid, explained_at: now },
    });
    if (r.count === 0) {
      const c = await prismaClient.cashReconciliation.findUnique({ where: { uuid } });
      if (!c) throw new CustomError('Conferência não encontrada.', 404);
      throw new CustomError(c.difference === 0 ? 'Esta conferência fechou, não há diferença a explicar.' : 'Esta diferença já foi explicada.', 400);
    }
    return prismaClient.cashReconciliation.findUniqueOrThrow({ where: { uuid } });
  }

  async list(page: number, limit: number, todayDate: Date) {
    const [rows, count, doneToday] = await Promise.all([
      prismaClient.cashReconciliation.findMany({ orderBy: [{ reference_date: 'desc' }, { created_at: 'desc' }], skip: (page - 1) * limit, take: limit }),
      prismaClient.cashReconciliation.count(),
      prismaClient.cashReconciliation.count({ where: { reference_date: todayDate } }),
    ]);
    const ids = [...new Set(rows.flatMap((r) => [r.checked_by, r.explained_by]).filter(Boolean) as string[])];
    const admins = await prismaClient.correctAdmin.findMany({ where: { uuid: { in: ids } }, select: { uuid: true, name: true } });
    return { rows, count, doneToday: doneToday > 0, admins: new Map(admins.map((a) => [a.uuid, a.name])) };
  }

  async adminNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const list = [...new Set(ids.filter(Boolean) as string[])];
    const admins = await prismaClient.correctAdmin.findMany({ where: { uuid: { in: list } }, select: { uuid: true, name: true } });
    return new Map(admins.map((a) => [a.uuid, a.name]));
  }

  findById(uuid: string) {
    return prismaClient.cashReconciliation.findUnique({ where: { uuid } });
  }
}
