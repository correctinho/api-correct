import { Prisma } from '@prisma/client';

type Db = Prisma.TransactionClient | { $queryRaw: Prisma.TransactionClient['$queryRaw'] };

/** Cada parcela da conta, em centavos. Serve para mostrar de onde veio o saldo esperado. */
export interface ExpectedBalanceBreakdown {
  user_wallets: number; // carteiras dos usuários e benefícios pré-pagos (inclui a carteira Correct)
  partner_accounts: number; // contas dos parceiros (dinheiro já liberado a eles)
  partner_credits_pending: number; // créditos de parceiro ainda a liberar (restante = saldo - já gasto)
  correct_account: number; // receita da Correct
  withdrawals_in_transit: number; // saques pedidos e ainda não pagos (já saíram da carteira, ainda estão no banco)
  orders_in_custody: number; // pedidos com entrega em trânsito (já saíram do usuário, ainda estão no banco)
  employers_receivable: number; // PARCELA NEGATIVA: o que os empregadores ainda devem (faturas em aberto + consumo do ciclo atual)
  employers_open_invoices: number; // detalhe de employers_receivable: faturas pendentes e vencidas
  employers_cycle_usage: number; // detalhe de employers_receivable: consumo pós-pago ainda não faturado
  expected_balance: number;
}

const num = (v: unknown) => Number(v ?? 0);

/**
 * Saldo que a conta do banco deveria ter, pelo que o sistema registra:
 *   carteiras + contas de parceiros + créditos de parceiro a liberar + conta da Correct + saques em trânsito + pedidos em custódia
 *   - o que os empregadores ainda devem (o pós-pago gera compra e crédito ao parceiro sem entrada de dinheiro até a fatura ser paga).
 * Só leitura. Passe a transação se quiser um retrato consistente de todas as parcelas.
 */
export async function computeExpectedBalance(db: Db): Promise<ExpectedBalanceBreakdown> {
  const [wallets] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(ui.balance), 0) AS v FROM user_item ui JOIN items it ON it.uuid = ui.item_uuid WHERE it.item_category = 'pre_pago'`;
  const [partners] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(balance), 0) AS v FROM business_account`;
  const [credits] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(balance - spent_amount), 0) AS v FROM partner_credits WHERE status = 'PENDING'`;
  const [correct] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(balance), 0) AS v FROM correct_account`;
  const [transit] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(amount), 0) AS v FROM wallet_withdrawals WHERE status = 'REQUESTED'`;
  const [custody] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(amount_held), 0) AS v FROM ecommerce_order_custody WHERE status = 'HELD'`;
  const [invoices] = await db.$queryRaw<{ v: bigint }[]>`SELECT COALESCE(SUM(total_amount), 0) AS v FROM employer_invoices WHERE status IN ('PENDING', 'OVERDUE')`;
  // Consumo do ciclo atual = limite vigente - saldo (limite do ciclo; se não definido, o do grupo; por último o próprio saldo).
  // Só itens ATIVOS: o pós-pago inativo nunca foi ativado e tem saldo 0 com limite cadastrado, o que não é consumo.
  const [usage] = await db.$queryRaw<{ v: bigint }[]>`
    SELECT COALESCE(SUM(GREATEST(COALESCE(ui.cycle_limit, bg.value, ui.balance) - ui.balance, 0)), 0) AS v
    FROM user_item ui
    JOIN items it ON it.uuid = ui.item_uuid
    LEFT JOIN benefit_groups bg ON bg.uuid = ui.group_uuid
    WHERE it.item_category = 'pos_pago' AND ui.status = 'active'`;

  const b = {
    user_wallets: num(wallets.v), partner_accounts: num(partners.v), partner_credits_pending: num(credits.v), correct_account: num(correct.v),
    withdrawals_in_transit: num(transit.v), orders_in_custody: num(custody.v),
    employers_open_invoices: num(invoices.v), employers_cycle_usage: num(usage.v),
  };
  const employers_receivable = b.employers_open_invoices + b.employers_cycle_usage;
  const expected_balance = b.user_wallets + b.partner_accounts + b.partner_credits_pending + b.correct_account + b.withdrawals_in_transit + b.orders_in_custody - employers_receivable;
  return { ...b, employers_receivable, expected_balance };
}
