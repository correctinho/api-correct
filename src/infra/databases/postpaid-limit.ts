import { Prisma } from '@prisma/client';
import { CustomError } from '../../errors/custom.error';
import { newDateF } from '../../utils/date';

export type DbTx = Prisma.TransactionClient;

// Regras do limite do benefício pós-pago (valores em centavos):
//  - `balance`          = quanto o colaborador ainda pode gastar agora (limite - consumo do ciclo)
//  - `cycle_limit`      = limite vigente neste ciclo
//  - `next_cycle_limit` = limite agendado (só reduções) que passa a valer na virada do ciclo
// AUMENTO vale na hora: soma a diferença ao saldo (o consumo do ciclo continua contando).
// REDUÇÃO nunca vale na hora: fica agendada e é aplicada na virada do ciclo.
// Toda alteração de saldo grava extrato (user_item_history) na mesma transação, com a linha travada.

export type LockedUserItem = {
  uuid: string;
  balance: number;
  status: string;
  cycle_limit: number | null;
  next_cycle_limit: number | null;
  group_uuid: string | null;
  business_info_uuid: string | null;
  item_category: string;
};

// Trava a linha do benefício até o fim da transação: nenhuma compra ou ajuste simultâneo passa por cima.
export async function lockUserItem(tx: DbTx, userItemUuid: string): Promise<LockedUserItem> {
  const rows = await tx.$queryRaw<LockedUserItem[]>`
    SELECT ui.uuid, ui.balance, ui.status::text AS status, ui.cycle_limit, ui.next_cycle_limit,
           ui.group_uuid, ui.business_info_uuid, it.item_category::text AS item_category
    FROM user_item ui
    JOIN items it ON it.uuid = ui.item_uuid
    WHERE ui.uuid = ${userItemUuid}
    FOR UPDATE OF ui`;
  if (!rows[0]) throw new CustomError('Benefício não encontrado.', 404);
  return rows[0];
}

async function groupValueOf(tx: DbTx, groupUuid: string | null): Promise<number | null> {
  if (!groupUuid) return null;
  const group = await tx.benefitGroups.findUnique({ where: { uuid: groupUuid }, select: { value: true } });
  return group ? group.value : null;
}

// Limite vigente: o do ciclo; se ainda não foi definido, o valor do grupo; por último o saldo.
export function effectiveCycleLimit(row: LockedUserItem, groupValue: number | null): number {
  return row.cycle_limit ?? groupValue ?? row.balance;
}

// Leva o saldo a um valor exato (ativação/crédito inicial) com extrato. Quem chama já travou a linha.
export async function setBalanceWithStatement(
  tx: DbTx,
  row: LockedUserItem,
  targetBalance: number,
  eventType: 'BENEFIT_CREDITED' | 'BALANCE_ADJUSTMENT' | 'LIMIT_RENEWED',
  limits?: { cycle_limit?: number | null; next_cycle_limit?: number | null }
): Promise<void> {
  if (!Number.isInteger(targetBalance) || targetBalance < 0) throw new CustomError('Valor inválido para o saldo do benefício.', 400);
  const delta = targetBalance - row.balance;
  await tx.userItem.update({
    where: { uuid: row.uuid },
    data: { balance: targetBalance, ...limits, updated_at: newDateF(new Date()) },
  });
  if (delta !== 0) {
    await tx.userItemHistory.create({
      data: {
        user_item_uuid: row.uuid,
        event_type: eventType,
        amount: delta,
        balance_before: row.balance,
        balance_after: targetBalance,
      },
    });
  }
}

// Crédito na ativação do benefício: soma ao saldo e define o limite do ciclo (pós-pago).
export async function creditOnActivation(tx: DbTx, userItemUuid: string, targetBalance: number, cycleLimit: number | null): Promise<void> {
  const row = await lockUserItem(tx, userItemUuid);
  const eventType = targetBalance >= row.balance ? 'BENEFIT_CREDITED' : 'BALANCE_ADJUSTMENT';
  await setBalanceWithStatement(tx, row, targetBalance, eventType, cycleLimit === null ? undefined : { cycle_limit: cycleLimit, next_cycle_limit: null });
}

export type ChangeLimitOutcome = 'increased' | 'scheduled' | 'schedule_cancelled' | 'unchanged';
export type ChangeLimitResult = {
  outcome: ChangeLimitOutcome;
  current_limit: number; // limite vigente após a operação
  next_cycle_limit: number | null; // limite agendado para o próximo ciclo (se houver)
  balance: number; // saldo disponível após a operação
};

export async function changePostpaidLimit(
  tx: DbTx,
  params: { userItemUuid: string; businessInfoUuid: string; newLimit: number; previousGroupLimit?: number; allowBlocked?: boolean }
): Promise<ChangeLimitResult> {
  const { userItemUuid, businessInfoUuid, newLimit } = params;
  if (!Number.isInteger(newLimit) || newLimit < 0) throw new CustomError('O limite deve ser um valor inteiro, em centavos, maior ou igual a zero.', 400);

  const row = await lockUserItem(tx, userItemUuid);
  if (row.business_info_uuid !== businessInfoUuid) throw new CustomError('Você não tem permissão para alterar este benefício.', 403);
  if (row.item_category !== 'pos_pago') throw new CustomError('Só é possível alterar o limite de benefícios pós-pagos.', 400);
  if (row.status !== 'active' && !(params.allowBlocked && row.status === 'blocked')) throw new CustomError('O benefício precisa estar ativo para ter o limite alterado.', 400);

  // Sem limite próprio definido, vale o do grupo; ao editar o grupo, o valor ANTERIOR dele é a referência.
  const current = effectiveCycleLimit(row, params.previousGroupLimit ?? (await groupValueOf(tx, row.group_uuid)));

  if (newLimit === current) {
    // Pedir o limite atual cancela uma redução que estava agendada.
    if (row.next_cycle_limit !== null) {
      await tx.userItem.update({ where: { uuid: row.uuid }, data: { cycle_limit: current, next_cycle_limit: null, updated_at: newDateF(new Date()) } });
      return { outcome: 'schedule_cancelled', current_limit: current, next_cycle_limit: null, balance: row.balance };
    }
    return { outcome: 'unchanged', current_limit: current, next_cycle_limit: null, balance: row.balance };
  }

  if (newLimit > current) {
    const delta = newLimit - current;
    const after = row.balance + delta;
    await tx.userItem.update({
      where: { uuid: row.uuid },
      data: { balance: after, cycle_limit: newLimit, next_cycle_limit: null, updated_at: newDateF(new Date()) },
    });
    await tx.userItemHistory.create({
      data: { user_item_uuid: row.uuid, event_type: 'BALANCE_ADJUSTMENT', amount: delta, balance_before: row.balance, balance_after: after },
    });
    return { outcome: 'increased', current_limit: newLimit, next_cycle_limit: null, balance: after };
  }

  // Redução: não mexe no saldo; só agenda para a virada do ciclo.
  await tx.userItem.update({ where: { uuid: row.uuid }, data: { cycle_limit: current, next_cycle_limit: newLimit, updated_at: newDateF(new Date()) } });
  return { outcome: 'scheduled', current_limit: current, next_cycle_limit: newLimit, balance: row.balance };
}

// Editar o valor do grupo aplica a mesma regra a cada colaborador ativo do grupo (pós-pago):
// aumento na hora, redução agendada. Tudo numa transação (ou todos ou nenhum).
export async function applyGroupLimitToMembers(
  tx: DbTx,
  params: { groupUuid: string; businessInfoUuid: string; newLimit: number; previousGroupLimit?: number }
): Promise<{ increased: number; scheduled: number; unchanged: number }> {
  const members = await tx.userItem.findMany({
    where: { group_uuid: params.groupUuid, business_info_uuid: params.businessInfoUuid, status: { in: ['active', 'blocked'] }, Item: { item_category: 'pos_pago' } }, // bloqueado também: ao reativar ele não pode ficar com o limite antigo
    select: { uuid: true },
    orderBy: { uuid: 'asc' },
  });
  const summary = { increased: 0, scheduled: 0, unchanged: 0 };
  for (const m of members) {
    const r = await changePostpaidLimit(tx, { userItemUuid: m.uuid, businessInfoUuid: params.businessInfoUuid, newLimit: params.newLimit, previousGroupLimit: params.previousGroupLimit, allowBlocked: true });
    if (r.outcome === 'increased') summary.increased++;
    else if (r.outcome === 'scheduled') summary.scheduled++;
    else summary.unchanged++;
  }
  return summary;
}

// Virada do ciclo: o saldo volta ao limite do próximo ciclo (agendado, ou o vigente, ou o do grupo).
// Devolve a diferença aplicada, ou null se nada mudou (ou se o benefício não está mais ativo).
export async function renewCycleLimit(tx: DbTx, userItemUuid: string, groupValue: number | null): Promise<number | null> {
  const row = await lockUserItem(tx, userItemUuid);
  if (!['active', 'blocked'].includes(row.status) || row.item_category !== 'pos_pago') return null;

  const target = row.next_cycle_limit ?? row.cycle_limit ?? groupValue ?? row.balance;
  if (row.balance === target && row.cycle_limit === target && row.next_cycle_limit === null) return null;

  await setBalanceWithStatement(tx, row, target, 'LIMIT_RENEWED', { cycle_limit: target, next_cycle_limit: null });
  return target - row.balance;
}
