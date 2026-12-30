import { CorrectAccountEntry, CorrectAccountEntryDirection, CorrectAccountEntryReason } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { newDateF } from '../../../utils/date';

export interface NewEntry {
  direction: CorrectAccountEntryDirection;
  reason: CorrectAccountEntryReason;
  amount: number;
  description: string;
  reference_date: Date;
  created_by: string;
}

/**
 * Único lugar onde um lançamento manual mexe na conta da Correct.
 * Numa transação: grava o lançamento, altera o saldo (de forma atômica) e grava o extrato apontando para ele.
 * A saída pode deixar a conta negativa de propósito: a tarifa já foi cobrada pelo banco e precisa estar no sistema.
 */
export class CorrectAccountEntriesPrismaRepository {
  create(data: NewEntry): Promise<CorrectAccountEntry> {
    return prismaClient.$transaction(async (tx) => {
      const correct = await tx.correctAccount.findFirst({ select: { uuid: true } });
      if (!correct) throw new CustomError('Conta da Correct não encontrada.', 500);
      const entry = await tx.correctAccountEntry.create({ data });
      const delta = data.direction === 'ENTRY' ? data.amount : -data.amount;
      const updated = await tx.correctAccount.update({
        where: { uuid: correct.uuid },
        data: { balance: { increment: delta }, updated_at: newDateF(new Date()) },
        select: { balance: true },
      });
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correct.uuid, event_type: data.direction === 'ENTRY' ? 'MANUAL_ADJUSTMENT' : 'SERVICE_COST',
          amount: delta, balance_before: updated.balance - delta, balance_after: updated.balance, related_entry_uuid: entry.uuid,
        },
      });
      return entry;
    });
  }

  async list(page: number, limit: number) {
    const [rows, count] = await Promise.all([
      prismaClient.correctAccountEntry.findMany({ orderBy: [{ created_at: 'desc' }], skip: (page - 1) * limit, take: limit }),
      prismaClient.correctAccountEntry.count(),
    ]);
    const ids = [...new Set(rows.map((r) => r.created_by))];
    const admins = await prismaClient.correctAdmin.findMany({ where: { uuid: { in: ids } }, select: { uuid: true, name: true } });
    return { rows, count, admins: new Map(admins.map((a) => [a.uuid, a.name])) };
  }

  async adminName(uuid: string): Promise<string | null> {
    return (await prismaClient.correctAdmin.findUnique({ where: { uuid }, select: { name: true } }))?.name ?? null;
  }
}
