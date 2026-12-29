import { Prisma } from '@prisma/client';
import { CustomError } from '../../errors/custom.error';
import { calculatePostPaidCycleSettlementDateAsDate, newDateF } from '../../utils/date';

export type DbTx = Prisma.TransactionClient;

// Marca a cobrança como em processamento só se ainda estiver pendente.
// Quem perde a corrida (duplo toque, reenvio) recebe 409 e nada é gravado.
export async function claimPendingTransaction(tx: DbTx, transactionUuid: string): Promise<void> {
  const claimed = await tx.transactions.updateMany({
    where: { uuid: transactionUuid, status: 'pending' },
    data: { updated_at: newDateF(new Date()) },
  });
  if (claimed.count === 0) {
    const err: any = new CustomError(
      `Transação ${transactionUuid} não está pendente (já paga, cancelada ou inexistente).`,
      409
    );
    err.alreadyProcessed = true;
    throw err;
  }
}

// Compras novas do PÓS-PAGO de uma empresa suspensa pela Correct (fatura atrasada, por exemplo) são recusadas.
// Vale só para benefício pós-pago de empregador; pré-pago, carteira Correct e assinatura não são afetados.
// Compras já feitas e estornos não passam por aqui, então nada do que já aconteceu é desfeito.
export async function assertPostpaidNotSuspended(tx: DbTx, userItemUuid: string): Promise<void> {
  const item = await tx.userItem.findUnique({
    where: { uuid: userItemUuid },
    select: { business_info_uuid: true, Item: { select: { item_category: true } } },
  });
  if (!item?.business_info_uuid || item.Item?.item_category !== 'pos_pago') return;
  const company = await tx.businessInfo.findUnique({
    where: { uuid: item.business_info_uuid },
    select: { postpaid_suspended_at: true },
  });
  if (company?.postpaid_suspended_at) {
    throw new CustomError('Este benefício está temporariamente indisponível para novas compras. Procure o RH da sua empresa.', 403);
  }
}

// Debita só se o saldo cobrir o valor, de forma atômica no banco. Devolve o saldo após o débito.
export async function debitUserItemGuarded(
  tx: DbTx,
  userItemUuid: string,
  amount: number,
  insufficientMessage: string
): Promise<number> {
  await assertPostpaidNotSuspended(tx, userItemUuid);
  const debited = await tx.userItem.updateMany({
    where: { uuid: userItemUuid, balance: { gte: amount } },
    data: { balance: { decrement: amount }, updated_at: newDateF(new Date()) },
  });
  if (debited.count === 0) {
    throw new CustomError(insufficientMessage, 403);
  }
  const row = await tx.userItem.findUnique({
    where: { uuid: userItemUuid },
    select: { balance: true },
  });
  return row!.balance;
}

// Data em que a loja poderá receber uma venda pós-pago: depende do dia de corte e do fuso do EMPREGADOR do benefício.
// Sem dia de corte configurado a compra é recusada (a loja nunca seria liberada na data certa).
export async function postPaidSettlementDate(tx: DbTx, payerUserItemUuid: string, purchaseDate: Date): Promise<Date> {
  const userItem = await tx.userItem.findUnique({
    where: { uuid: payerUserItemUuid },
    select: { item_uuid: true, business_info_uuid: true },
  });
  if (!userItem?.business_info_uuid) {
    throw new CustomError('O benefício pós-pago não está vinculado a um empregador.', 400);
  }
  const details = await tx.employerItemDetails.findFirst({
    where: { item_uuid: userItem.item_uuid, business_info_uuid: userItem.business_info_uuid },
    select: { cycle_end_day: true },
  });
  if (!details?.cycle_end_day) {
    throw new CustomError('Dia de corte não configurado para o empregador neste benefício.', 404);
  }
  const employer = await tx.businessInfo.findUnique({
    where: { uuid: userItem.business_info_uuid },
    select: { timezone: true },
  });
  return calculatePostPaidCycleSettlementDateAsDate(
    purchaseDate,
    details.cycle_end_day,
    employer?.timezone || 'America/Campo_Grande'
  );
}

// Só benefício ativo, ou "a cancelar" (pré-pago que ainda usa o saldo restante), pode gastar.
// Bloqueado, inativo e cancelado nunca movimentam dinheiro (lista de permitidos, não de proibidos).
export function canUserItemSpend(status: string | undefined | null): boolean {
  return status === 'active' || status === 'to_be_cancelled';
}
