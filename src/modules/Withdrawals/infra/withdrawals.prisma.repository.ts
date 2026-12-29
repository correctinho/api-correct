import { Prisma, WalletWithdrawal, WithdrawalPixKeyType, WithdrawalStatus } from '@prisma/client';
import { CustomError } from '../../../errors/custom.error';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { DbTx } from '../../../infra/databases/money-guards';
import { ensureCorrectWallet } from '../../../infra/databases/correct-wallet';
import { MAX_DAILY_WITHDRAWAL_CENTS } from '../domain/withdrawal.rules';

export interface NewWithdrawal {
  user_info_uuid: string;
  amount: number;
  pix_key_type: WithdrawalPixKeyType;
  pix_key: string;
  due_at: Date;
  day_start: Date;
}

/**
 * Único lugar onde o saque mexe em dinheiro.
 * Pedido: numa transação, trava o usuário, confere pedido em aberto e limite do dia, debita a carteira Correct só se houver saldo,
 * grava o extrato e cria o pedido. Recusa/cancelamento: o pedido só muda se ainda estiver Solicitado, e o valor volta com extrato,
 * tudo na mesma transação (nunca devolve duas vezes).
 */
export class WithdrawalsPrismaRepository {
  private async refund(tx: DbTx, w: WalletWithdrawal) {
    const wallet = await tx.userItem.update({ where: { uuid: w.user_item_uuid }, data: { balance: { increment: w.amount } }, select: { balance: true } });
    await tx.userItemHistory.create({
      data: { user_item_uuid: w.user_item_uuid, event_type: 'WITHDRAWAL_REVERSED', amount: w.amount, balance_before: wallet.balance - w.amount, balance_after: wallet.balance, related_withdrawal_uuid: w.uuid },
    });
  }

  async request(data: NewWithdrawal): Promise<WalletWithdrawal> {
    return prismaClient.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'withdrawal:' + data.user_info_uuid}))`;
      const user = await tx.userInfo.findUnique({ where: { uuid: data.user_info_uuid }, select: { status: true } });
      if (!user || user.status !== 'active') throw new CustomError('Seu cadastro precisa estar aprovado e ativo para sacar.', 403);

      const open = await tx.walletWithdrawal.count({ where: { user_info_uuid: data.user_info_uuid, status: 'REQUESTED' } });
      if (open > 0) throw new CustomError('Você já tem um saque em andamento. Aguarde o pagamento ou cancele o pedido.', 400);

      const today = await tx.walletWithdrawal.aggregate({
        _sum: { amount: true },
        where: { user_info_uuid: data.user_info_uuid, status: { in: ['REQUESTED', 'PAID'] }, requested_at: { gte: data.day_start } },
      });
      const used = today._sum.amount ?? 0;
      if (used + data.amount > MAX_DAILY_WITHDRAWAL_CENTS) throw new CustomError('Limite diário de saques atingido. Tente novamente amanhã ou peça um valor menor.', 400);

      const wallet = await ensureCorrectWallet(tx, data.user_info_uuid);
      const debited = await tx.userItem.updateMany({ where: { uuid: wallet.uuid, balance: { gte: data.amount } }, data: { balance: { decrement: data.amount } } });
      if (debited.count === 0) throw new CustomError('Saldo insuficiente na carteira Correct.', 400);
      const after = (await tx.userItem.findUniqueOrThrow({ where: { uuid: wallet.uuid }, select: { balance: true } })).balance;

      const created = await tx.walletWithdrawal.create({
        data: { user_info_uuid: data.user_info_uuid, user_item_uuid: wallet.uuid, amount: data.amount, pix_key_type: data.pix_key_type, pix_key: data.pix_key, status: 'REQUESTED', due_at: data.due_at },
      });
      await tx.userItemHistory.create({
        data: { user_item_uuid: wallet.uuid, event_type: 'WITHDRAWAL_REQUESTED', amount: -data.amount, balance_before: after + data.amount, balance_after: after, related_withdrawal_uuid: created.uuid },
      });
      return created;
    });
  }

  /** Recusa (admin) ou cancelamento (usuário): só vale se ainda estiver Solicitado; devolve o valor com extrato. */
  async closeAndRefund(uuid: string, how: { kind: 'REJECTED'; admin_uuid: string; reason: string; now: Date } | { kind: 'CANCELLED'; user_info_uuid: string; now: Date }): Promise<WalletWithdrawal> {
    return prismaClient.$transaction(async (tx) => {
      const where: Prisma.WalletWithdrawalWhereInput = { uuid, status: 'REQUESTED', ...(how.kind === 'CANCELLED' ? { user_info_uuid: how.user_info_uuid } : {}) };
      const data: Prisma.WalletWithdrawalUpdateManyMutationInput = how.kind === 'REJECTED'
        ? { status: 'REJECTED', decided_by: how.admin_uuid, decided_at: how.now, reject_reason: how.reason }
        : { status: 'CANCELLED', cancelled_at: how.now };
      const claimed = await tx.walletWithdrawal.updateMany({ where, data });
      if (claimed.count === 0) {
        const w = await tx.walletWithdrawal.findUnique({ where: { uuid } });
        if (!w || (how.kind === 'CANCELLED' && w.user_info_uuid !== how.user_info_uuid)) throw new CustomError('Saque não encontrado.', 404);
        throw new CustomError('Este saque já foi decidido.', 400);
      }
      const w = await tx.walletWithdrawal.findUniqueOrThrow({ where: { uuid } });
      await this.refund(tx, w);
      return w;
    });
  }

  /** Pagamento: marca como Pago (só se ainda estiver Solicitado), com quem pagou, quando e o comprovante. */
  async markPaid(uuid: string, admin_uuid: string, proof: { path: string; name: string }, now: Date): Promise<WalletWithdrawal> {
    const claimed = await prismaClient.walletWithdrawal.updateMany({
      where: { uuid, status: 'REQUESTED' },
      data: { status: 'PAID', decided_by: admin_uuid, decided_at: now, paid_at: now, proof_path: proof.path, proof_name: proof.name },
    });
    if (claimed.count === 0) {
      const w = await prismaClient.walletWithdrawal.findUnique({ where: { uuid } });
      throw w ? new CustomError('Este saque já foi decidido.', 400) : new CustomError('Saque não encontrado.', 404);
    }
    return prismaClient.walletWithdrawal.findUniqueOrThrow({ where: { uuid } });
  }

  findById(uuid: string) {
    return prismaClient.walletWithdrawal.findUnique({ where: { uuid } });
  }

  listByUser(user_info_uuid: string) {
    return prismaClient.walletWithdrawal.findMany({ where: { user_info_uuid }, orderBy: { requested_at: 'desc' }, take: 50 });
  }

  async usedToday(user_info_uuid: string, day_start: Date): Promise<number> {
    const r = await prismaClient.walletWithdrawal.aggregate({ _sum: { amount: true }, where: { user_info_uuid, status: { in: ['REQUESTED', 'PAID'] }, requested_at: { gte: day_start } } });
    return r._sum.amount ?? 0;
  }

  getUser(uuid: string) {
    return prismaClient.userInfo.findUnique({ where: { uuid }, select: { uuid: true, document: true, full_name: true, status: true } });
  }

  async list(filters: { status?: WithdrawalStatus; page: number; limit: number }) {
    const where = filters.status ? { status: filters.status } : {};
    // Pedidos em aberto primeiro, do mais antigo (o que vence antes) para o mais novo; os demais do mais recente.
    const [rows, count] = await Promise.all([
      prismaClient.walletWithdrawal.findMany({ where, orderBy: filters.status === 'REQUESTED' ? { requested_at: 'asc' } : { requested_at: 'desc' }, skip: (filters.page - 1) * filters.limit, take: filters.limit }),
      prismaClient.walletWithdrawal.count({ where }),
    ]);
    const userIds = [...new Set(rows.map((r) => r.user_info_uuid))];
    const adminIds = [...new Set(rows.map((r) => r.decided_by).filter(Boolean) as string[])];
    const [users, admins] = await Promise.all([
      prismaClient.userInfo.findMany({ where: { uuid: { in: userIds } }, select: { uuid: true, full_name: true, document: true } }),
      prismaClient.correctAdmin.findMany({ where: { uuid: { in: adminIds } }, select: { uuid: true, name: true } }),
    ]);
    return { rows, count, users: new Map(users.map((u) => [u.uuid, u])), admins: new Map(admins.map((a) => [a.uuid, a.name])) };
  }
}
