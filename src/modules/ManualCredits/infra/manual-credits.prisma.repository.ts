import { ManualCredit, ManualCreditReason, ManualCreditStatus } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { DbTx } from '../../../infra/databases/money-guards';
import { ensureCorrectWallet } from '../../../infra/databases/correct-wallet';
import { newDateF } from '../../../utils/date';

export interface NewManualCredit {
  user_info_uuid: string;
  amount: number;
  reason: ManualCreditReason;
  description: string;
  created_by: string;
}

/**
 * Único lugar onde o crédito manual mexe em dinheiro.
 * Numa transação só: debita a conta da Correct (só se houver saldo), credita a carteira Correct do usuário e grava o extrato
 * dos dois lados apontando para o crédito. Se qualquer passo falhar, nada fica gravado.
 */
export class ManualCreditsPrismaRepository {
  private async moveMoney(tx: DbTx, credit: { uuid: string; user_info_uuid: string; amount: number }) {
    const user = await tx.userInfo.findUnique({ where: { uuid: credit.user_info_uuid }, select: { status: true } });
    if (!user) throw new CustomError('Usuário não encontrado.', 404);
    if (user.status !== 'active') throw new CustomError('O usuário precisa estar ativo para receber crédito.', 400);

    const wallet = await ensureCorrectWallet(tx, credit.user_info_uuid);
    const correct = await tx.correctAccount.findFirst({ select: { uuid: true } });
    if (!correct) throw new CustomError('Conta da Correct não encontrada.', 500);

    // Débito condicional: só desconta se o saldo cobrir o valor (a conta da Correct nunca fica negativa, nem com dois créditos ao mesmo tempo).
    const debited = await tx.correctAccount.updateMany({
      where: { uuid: correct.uuid, balance: { gte: credit.amount } },
      data: { balance: { decrement: credit.amount }, updated_at: newDateF(new Date()) },
    });
    if (debited.count === 0) throw new CustomError('Saldo da conta da Correct insuficiente para este crédito.', 400);
    const correctAfter = (await tx.correctAccount.findUniqueOrThrow({ where: { uuid: correct.uuid }, select: { balance: true } })).balance;
    await tx.correctAccountHistory.create({
      data: { correct_account_uuid: correct.uuid, event_type: 'MANUAL_CREDIT_SENT', amount: -credit.amount, balance_before: correctAfter + credit.amount, balance_after: correctAfter, related_manual_credit_uuid: credit.uuid },
    });

    const before = (await tx.userItem.findUniqueOrThrow({ where: { uuid: wallet.uuid }, select: { balance: true } })).balance;
    await tx.userItem.update({ where: { uuid: wallet.uuid }, data: { balance: { increment: credit.amount }, updated_at: newDateF(new Date()) } });
    await tx.userItemHistory.create({
      data: { user_item_uuid: wallet.uuid, event_type: 'MANUAL_CREDIT', amount: credit.amount, balance_before: before, balance_after: before + credit.amount, related_manual_credit_uuid: credit.uuid },
    });
    return wallet.uuid;
  }

  /** Crédito até o teto: já nasce concluído, com o dinheiro movimentado. */
  createAndComplete(data: NewManualCredit, now: Date): Promise<ManualCredit> {
    return prismaClient.$transaction(async (tx) => {
      const created = await tx.manualCredit.create({ data: { ...data, status: 'COMPLETED', completed_at: now } });
      const walletUuid = await this.moveMoney(tx, created);
      return tx.manualCredit.update({ where: { uuid: created.uuid }, data: { user_item_uuid: walletUuid } });
    });
  }

  /** Crédito acima do teto: fica aguardando o segundo administrador, sem mexer em dinheiro. */
  async createPending(data: NewManualCredit): Promise<ManualCredit> {
    const user = await prismaClient.userInfo.findUnique({ where: { uuid: data.user_info_uuid }, select: { status: true } });
    if (!user) throw new CustomError('Usuário não encontrado.', 404);
    if (user.status !== 'active') throw new CustomError('O usuário precisa estar ativo para receber crédito.', 400);
    return prismaClient.manualCredit.create({ data: { ...data, status: 'PENDING_APPROVAL' } });
  }

  findById(uuid: string) {
    return prismaClient.manualCredit.findUnique({ where: { uuid } });
  }

  /** Aprovação: só por outro administrador, só uma vez; o dinheiro se move nesta mesma transação. */
  approve(uuid: string, approverUuid: string, now: Date): Promise<ManualCredit> {
    return prismaClient.$transaction(async (tx) => {
      const claimed = await tx.manualCredit.updateMany({
        where: { uuid, status: 'PENDING_APPROVAL', created_by: { not: approverUuid } },
        data: { status: 'COMPLETED', decided_by: approverUuid, decided_at: now, completed_at: now },
      });
      if (claimed.count === 0) {
        const c = await tx.manualCredit.findUnique({ where: { uuid } });
        if (!c) throw new CustomError('Crédito não encontrado.', 404);
        if (c.status !== 'PENDING_APPROVAL') throw new CustomError('Este crédito já foi decidido.', 400);
        throw new CustomError('Quem pediu o crédito não pode aprová-lo: é preciso outro administrador.', 403);
      }
      const credit = await tx.manualCredit.findUniqueOrThrow({ where: { uuid } });
      const walletUuid = await this.moveMoney(tx, credit);
      return tx.manualCredit.update({ where: { uuid }, data: { user_item_uuid: walletUuid } });
    });
  }

  async reject(uuid: string, deciderUuid: string, reason: string, now: Date): Promise<ManualCredit> {
    const r = await prismaClient.manualCredit.updateMany({
      where: { uuid, status: 'PENDING_APPROVAL' },
      data: { status: 'REJECTED', decided_by: deciderUuid, decided_at: now, reject_reason: reason },
    });
    if (r.count === 0) {
      const c = await this.findById(uuid);
      throw c ? new CustomError('Este crédito já foi decidido.', 400) : new CustomError('Crédito não encontrado.', 404);
    }
    return prismaClient.manualCredit.findUniqueOrThrow({ where: { uuid } });
  }

  async list(filters: { status?: ManualCreditStatus; page: number; limit: number }) {
    const where = filters.status ? { status: filters.status } : {};
    const [rows, count] = await Promise.all([
      prismaClient.manualCredit.findMany({ where, orderBy: { created_at: 'desc' }, skip: (filters.page - 1) * filters.limit, take: filters.limit }),
      prismaClient.manualCredit.count({ where }),
    ]);
    const adminIds = [...new Set(rows.flatMap((r) => [r.created_by, r.decided_by]).filter(Boolean) as string[])];
    const userIds = [...new Set(rows.map((r) => r.user_info_uuid))];
    const [admins, users] = await Promise.all([
      prismaClient.correctAdmin.findMany({ where: { uuid: { in: adminIds } }, select: { uuid: true, name: true } }),
      prismaClient.userInfo.findMany({ where: { uuid: { in: userIds } }, select: { uuid: true, full_name: true, document: true } }),
    ]);
    return { rows, count, admins: new Map(admins.map((a) => [a.uuid, a.name])), users: new Map(users.map((u) => [u.uuid, u])) };
  }

  /** Créditos concluídos no período, para o relatório mensal por administrador. */
  async completedBetween(from: Date, to: Date) {
    const rows = await prismaClient.manualCredit.findMany({ where: { status: 'COMPLETED', completed_at: { gte: from, lt: to } }, orderBy: { completed_at: 'asc' } });
    const adminIds = [...new Set(rows.map((r) => r.created_by))];
    const admins = await prismaClient.correctAdmin.findMany({ where: { uuid: { in: adminIds } }, select: { uuid: true, name: true } });
    return { rows, admins: new Map(admins.map((a) => [a.uuid, a.name])) };
  }
}
