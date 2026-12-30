import { prismaClient } from '../../../infra/databases/prisma.config';

// Relatório de conciliação: SOMENTE LEITURA. Procura sinais de dinheiro fora do lugar e de sujeira antiga.
// Cada verificação devolve quantos casos achou e uma amostra. Não corrige nada.

export type Severity = 'erro' | 'atencao' | 'info';

export interface ReconciliationFinding {
    code: string;
    title: string;
    severity: Severity;
    explanation: string;
    count: number;
    samples: Record<string, unknown>[];
}

type Db = Pick<typeof prismaClient, '$queryRawUnsafe'>;

const SAMPLE_SIZE = 20;
const DAY_MS = 86_400_000;

// Contas que guardam saldo. Os nomes são fixos (nunca vêm de entrada do usuário).
const ACCOUNTS = [
    { kind: 'Benefício do usuário', table: 'user_item', history: 'user_item_history', fk: 'user_item_uuid', negative: 'erro' as Severity },
    { kind: 'Conta da loja', table: 'business_account', history: 'business_account_history', fk: 'business_account_uuid', negative: 'erro' as Severity },
    // A carteira Correct pode ficar negativa de propósito (estorno de cashback já gasto).
    { kind: 'Conta Correct', table: 'correct_account', history: 'correct_account_history', fk: 'correct_account_uuid', negative: 'info' as Severity },
];

const PIX_TYPES = ['CASH_IN_PIX_USER', 'CASH_IN_PIX_PARTNER', 'SUBSCRIPTION_PAYMENT', 'ONBOARDING_PIX', 'COMPANY_PRE_PAID_RECHARGE'];
const POS_TYPES = ['POS_PAYMENT', 'POS_OFFLINE_PAYMENT'];

async function finding(
    db: Db,
    meta: Pick<ReconciliationFinding, 'code' | 'title' | 'severity' | 'explanation'>,
    countSql: string,
    sampleSql: string,
    params: unknown[] = []
): Promise<ReconciliationFinding> {
    const countRows: any[] = await db.$queryRawUnsafe(countSql, ...params);
    const samples: any[] = await db.$queryRawUnsafe(`${sampleSql} LIMIT ${SAMPLE_SIZE}`, ...params);
    return { ...meta, count: Number(countRows[0]?.count ?? 0), samples };
}

export async function runReconciliation(db: Db = prismaClient, now: Date = new Date()): Promise<ReconciliationFinding[]> {
    const out: ReconciliationFinding[] = [];
    const twoDaysAgo = new Date(now.getTime() - 2 * DAY_MS);
    const twoHoursAgo = new Date(now.getTime() - 2 * 3_600_000);

    for (const a of ACCOUNTS) {
        out.push(await finding(db,
            { code: `SALDO_NEGATIVO:${a.table}`, title: `${a.kind}: saldo negativo`, severity: a.negative,
              explanation: a.negative === 'info' ? 'Esperado quando um estorno devolve cashback que já foi gasto.' : 'Saldo nunca deveria ficar abaixo de zero.' },
            `SELECT COUNT(*)::int AS count FROM ${a.table} WHERE balance < 0`,
            `SELECT uuid, balance FROM ${a.table} WHERE balance < 0 ORDER BY balance ASC`));

        out.push(await finding(db,
            { code: `EXTRATO_LINHA_INCOERENTE:${a.table}`, title: `${a.kind}: linha de extrato cujo valor não bate com antes/depois`, severity: 'erro',
              explanation: 'Em toda linha, saldo depois menos saldo antes deve ser igual ao valor movimentado.' },
            `SELECT COUNT(*)::int AS count FROM ${a.history} WHERE balance_after - balance_before <> amount`,
            `SELECT uuid, ${a.fk} AS conta, amount, balance_before, balance_after FROM ${a.history} WHERE balance_after - balance_before <> amount ORDER BY created_at DESC`));

        out.push(await finding(db,
            { code: `EXTRATO_QUEBRADO:${a.table}`, title: `${a.kind}: extrato com salto (saldo antes diferente do saldo depois da linha anterior)`, severity: 'atencao',
              explanation: 'Indica saldo alterado sem registro no extrato (ou linhas gravadas fora de ordem). Confirme caso a caso.' },
            `SELECT COUNT(*)::int AS count FROM (SELECT balance_before, LAG(balance_after) OVER (PARTITION BY ${a.fk} ORDER BY created_at, uuid) AS prev FROM ${a.history}) t WHERE prev IS NOT NULL AND balance_before <> prev`,
            `SELECT conta, uuid, balance_before, prev AS saldo_depois_da_linha_anterior, created_at FROM (SELECT ${a.fk} AS conta, uuid, balance_before, created_at, LAG(balance_after) OVER (PARTITION BY ${a.fk} ORDER BY created_at, uuid) AS prev FROM ${a.history}) t WHERE prev IS NOT NULL AND balance_before <> prev ORDER BY created_at DESC`));

        const drift = `FROM ${a.table} acc JOIN LATERAL (SELECT balance_after FROM ${a.history} h WHERE h.${a.fk} = acc.uuid ORDER BY h.created_at DESC, h.uuid DESC LIMIT 1) last ON TRUE WHERE last.balance_after <> acc.balance`;
        out.push(await finding(db,
            { code: `SALDO_DIFERE_DO_EXTRATO:${a.table}`, title: `${a.kind}: saldo atual diferente do último saldo do extrato`, severity: 'atencao',
              explanation: 'O saldo mudou sem linha de extrato ou algo foi gravado errado. Desde 2026-12-28 toda alteração de limite, ativação e virada de ciclo gera extrato; diferenças novas indicam um caminho que ainda grava saldo direto.' },
            `SELECT COUNT(*)::int AS count ${drift}`,
            `SELECT acc.uuid, acc.balance AS saldo_atual, last.balance_after AS ultimo_saldo_do_extrato, (acc.balance - last.balance_after) AS diferenca ${drift} ORDER BY ABS(acc.balance - last.balance_after) DESC`));
    }

    out.push(await finding(db,
        { code: 'VENDA_SEM_EXTRATO', title: 'Venda aprovada no balcão sem lançamento no extrato do cliente', severity: 'erro',
          explanation: 'Toda venda aprovada com benefício deve ter a saída registrada no extrato do cliente.' },
        `SELECT COUNT(*)::int AS count FROM transactions t WHERE t.status = 'success' AND t.transaction_type::text = ANY($1) AND t.user_item_uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_transaction_uuid = t.uuid)`,
        `SELECT t.uuid, t.transaction_type, t.net_price, t.created_at FROM transactions t WHERE t.status = 'success' AND t.transaction_type::text = ANY($1) AND t.user_item_uuid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_transaction_uuid = t.uuid) ORDER BY t.created_at DESC`,
        [POS_TYPES]));

    const isoDate = `t.created_at ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'`;
    out.push(await finding(db,
        { code: 'COBRANCA_PIX_PENDENTE_VELHA', title: 'Cobrança Pix pendente há mais de 2 dias', severity: 'info',
          explanation: 'O Pix já venceu e nunca foi pago. Sem rotina de limpeza, essas cobranças ficam pendentes para sempre.' },
        `SELECT COUNT(*)::int AS count FROM transactions t WHERE t.status = 'pending' AND t.transaction_type::text = ANY($1) AND ${isoDate} AND t.created_at::timestamp < $2::timestamp`,
        `SELECT t.uuid, t.transaction_type, t.net_price, t.created_at FROM transactions t WHERE t.status = 'pending' AND t.transaction_type::text = ANY($1) AND ${isoDate} AND t.created_at::timestamp < $2::timestamp ORDER BY t.created_at ASC`,
        [PIX_TYPES, twoDaysAgo.toISOString()]));

    out.push(await finding(db,
        { code: 'COBRANCA_BALCAO_PENDENTE_VELHA', title: 'Cobrança de balcão pendente há mais de 2 horas', severity: 'atencao',
          explanation: 'A rotina de abandono (a cada 30 minutos) deveria ter cancelado. Pode indicar que ela não está rodando.' },
        `SELECT COUNT(*)::int AS count FROM transactions t WHERE t.status = 'pending' AND t.transaction_type::text = ANY($1) AND ${isoDate} AND t.created_at::timestamp < $2::timestamp`,
        `SELECT t.uuid, t.transaction_type, t.net_price, t.created_at FROM transactions t WHERE t.status = 'pending' AND t.transaction_type::text = ANY($1) AND ${isoDate} AND t.created_at::timestamp < $2::timestamp ORDER BY t.created_at ASC`,
        [POS_TYPES, twoHoursAgo.toISOString()]));

    out.push(await finding(db,
        { code: 'ASSINATURA_AGUARDANDO_PIX_VELHA', title: 'Assinatura aguardando pagamento há mais de 2 dias', severity: 'info',
          explanation: 'O Pix de assinatura vence em 24 horas. Essas assinaturas podem ser canceladas na limpeza.' },
        `SELECT COUNT(*)::int AS count FROM subscriptions WHERE status = 'PENDING_PAYMENT' AND created_at < $1::timestamp`,
        `SELECT uuid, user_info_uuid, created_at FROM subscriptions WHERE status = 'PENDING_PAYMENT' AND created_at < $1::timestamp ORDER BY created_at ASC`,
        [twoDaysAgo.toISOString()]));

    out.push(await finding(db,
        { code: 'ASSINATURA_ATIVA_SEM_FIM', title: 'Assinatura ativa sem data de término', severity: 'atencao',
          explanation: 'Sem data de término a assinatura nunca expira. Acontecia com assinaturas pagas por Pix antes da correção; precisam de data manual.' },
        `SELECT COUNT(*)::int AS count FROM subscriptions WHERE status = 'ACTIVE' AND end_date IS NULL`,
        `SELECT uuid, user_info_uuid, subscription_plan_uuid, start_date, next_billing_date FROM subscriptions WHERE status = 'ACTIVE' AND end_date IS NULL ORDER BY start_date ASC`));

    out.push(await finding(db,
        { code: 'ASSINATURA_ATIVA_VENCIDA', title: 'Assinatura ativa com data de término há mais de 2 dias', severity: 'atencao',
          explanation: 'A rotina diária de expiração deveria ter encerrado. Pode indicar que ela não está rodando.' },
        `SELECT COUNT(*)::int AS count FROM subscriptions WHERE status = 'ACTIVE' AND end_date IS NOT NULL AND end_date < $1::timestamp`,
        `SELECT uuid, user_info_uuid, end_date FROM subscriptions WHERE status = 'ACTIVE' AND end_date IS NOT NULL AND end_date < $1::timestamp ORDER BY end_date ASC`,
        [twoDaysAgo.toISOString()]));

    out.push(await finding(db,
        { code: 'CREDITO_LOJA_ATRASADO', title: 'Crédito da loja pendente com data de liberação vencida há mais de 2 dias', severity: 'atencao',
          explanation: 'A rotina release-partner-credits deveria ter liberado. Pode indicar que ela não está agendada no cron-job.org.' },
        `SELECT COUNT(*)::int AS count FROM partner_credits WHERE status = 'PENDING' AND availability_date < $1::timestamp`,
        `SELECT uuid, business_account_uuid, balance, availability_date FROM partner_credits WHERE status = 'PENDING' AND availability_date < $1::timestamp ORDER BY availability_date ASC`,
        [twoDaysAgo.toISOString()]));

    out.push(await finding(db,
        { code: 'CREDITO_LOJA_INCOERENTE', title: 'Crédito da loja com saldo ou gasto negativo', severity: 'erro',
          explanation: 'Saldo e valor gasto de um crédito nunca podem ser negativos.' },
        `SELECT COUNT(*)::int AS count FROM partner_credits WHERE balance < 0 OR spent_amount < 0`,
        `SELECT uuid, business_account_uuid, balance, spent_amount, status FROM partner_credits WHERE balance < 0 OR spent_amount < 0 ORDER BY created_at DESC`));


    // Fatura do empregador: o total é a soma das linhas gravadas (é isso que admin e RH enxergam).
    out.push(await finding(db,
        { code: 'FATURA_TOTAL_DIFERENTE_DAS_LINHAS', title: 'Fatura com total diferente da soma das suas linhas', severity: 'erro',
          explanation: 'O total da fatura precisa ser exatamente a soma das vendas cobradas. Se diferir, o relatório do RH e o do admin não batem com o valor cobrado.' },
        `SELECT COUNT(*)::int AS count FROM (SELECT i.uuid FROM employer_invoices i LEFT JOIN employer_invoice_lines l ON l.invoice_uuid = i.uuid WHERE i.status <> 'CANCELED' GROUP BY i.uuid, i.total_amount HAVING i.total_amount <> COALESCE(SUM(l.amount), 0)) t`,
        `SELECT i.uuid, i.business_info_uuid, i.reference_month, i.total_amount, COALESCE(SUM(l.amount), 0)::int AS soma_das_linhas FROM employer_invoices i LEFT JOIN employer_invoice_lines l ON l.invoice_uuid = i.uuid WHERE i.status <> 'CANCELED' GROUP BY i.uuid, i.total_amount HAVING i.total_amount <> COALESCE(SUM(l.amount), 0) ORDER BY i.created_at DESC`));

    out.push(await finding(db,
        { code: 'FATURA_ESTORNO_SEM_EXTRATO', title: 'Linha de fatura estornada sem lançamento de devolução na carteira Correct', severity: 'erro',
          explanation: 'Venda estornada depois do fechamento precisa ter a entrada do valor no extrato da carteira Correct do colaborador.' },
        `SELECT COUNT(*)::int AS count FROM employer_invoice_lines l WHERE l.refunded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_item_history h JOIN user_item u ON u.uuid = h.user_item_uuid WHERE h.related_transaction_uuid = l.transaction_uuid AND h.event_type = 'REFUND_RECEIVED' AND u.item_name = 'Correct' AND u.user_info_uuid = l.user_info_uuid AND h.amount = l.refunded_amount)`,
        `SELECT l.uuid, l.invoice_uuid, l.transaction_uuid, l.refunded_amount FROM employer_invoice_lines l WHERE l.refunded_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM user_item_history h JOIN user_item u ON u.uuid = h.user_item_uuid WHERE h.related_transaction_uuid = l.transaction_uuid AND h.event_type = 'REFUND_RECEIVED' AND u.item_name = 'Correct' AND u.user_info_uuid = l.user_info_uuid AND h.amount = l.refunded_amount) ORDER BY l.refunded_at DESC`));

    // Regra do sistema: todo usuário do app tem a carteira pessoal "Correct".
    out.push(await finding(db,
        { code: 'USUARIO_SEM_CARTEIRA_CORRECT', title: 'Usuário do app sem a carteira pessoal Correct', severity: 'erro',
          explanation: 'Sem ela o usuário não recebe cashback nem estorno de venda já faturada. Importar o usuário de novo por CSV, ou cadastrá-lo como colaborador, cria a carteira.' },
        `SELECT COUNT(*)::int AS count FROM user_info u WHERE NOT EXISTS (SELECT 1 FROM user_item i WHERE i.user_info_uuid = u.uuid AND i.item_name = 'Correct')`,
        `SELECT u.uuid, u.created_at FROM user_info u WHERE NOT EXISTS (SELECT 1 FROM user_item i WHERE i.user_info_uuid = u.uuid AND i.item_name = 'Correct') ORDER BY u.created_at DESC`));
    out.push(await finding(db,
        { code: 'BENEFICIO_COM_SALDO_SEM_EXTRATO', title: 'Benefício do usuário com saldo e nenhuma linha de extrato', severity: 'atencao',
          explanation: 'Todo valor que entra no saldo precisa de extrato. Em dados antigos pode ser saldo criado antes do extrato existir; em dados novos indica caminho que grava saldo direto.' },
        `SELECT COUNT(*)::int AS count FROM user_item i WHERE i.balance <> 0 AND i.item_name <> 'Correct' AND NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.user_item_uuid = i.uuid AND h.amount <> 0)`,
        `SELECT i.uuid, i.item_name, i.status, i.balance, i.created_at FROM user_item i WHERE i.balance <> 0 AND i.item_name <> 'Correct' AND NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.user_item_uuid = i.uuid AND h.amount <> 0) ORDER BY i.balance DESC`));
    // Crédito manual concluído precisa ter o extrato dos dois lados (carteira do usuário e conta da Correct), com o mesmo valor.
    out.push(await finding(db,
        { code: 'CREDITO_MANUAL_SEM_EXTRATO_COMPLETO', title: 'Crédito manual concluído sem extrato correto nos dois lados', severity: 'erro',
          explanation: 'Todo crédito manual concluído precisa de uma linha de extrato na carteira do usuário (valor positivo) e outra na conta da Correct (mesmo valor, negativo).' },
        `SELECT COUNT(*)::int AS count FROM manual_credits m WHERE m.status = 'COMPLETED' AND (NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_manual_credit_uuid = m.uuid AND h.amount = m.amount) OR NOT EXISTS (SELECT 1 FROM correct_account_history c WHERE c.related_manual_credit_uuid = m.uuid AND c.amount = -m.amount))`,
        `SELECT m.uuid, m.user_info_uuid, m.amount, m.created_by, m.completed_at FROM manual_credits m WHERE m.status = 'COMPLETED' AND (NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_manual_credit_uuid = m.uuid AND h.amount = m.amount) OR NOT EXISTS (SELECT 1 FROM correct_account_history c WHERE c.related_manual_credit_uuid = m.uuid AND c.amount = -m.amount)) ORDER BY m.completed_at DESC`));
    out.push(await finding(db,
        { code: 'CREDITO_MANUAL_PENDENTE_VELHO', title: 'Crédito manual aguardando segundo administrador há mais de 3 dias', severity: 'info',
          explanation: 'Crédito acima do teto que ninguém aprovou nem recusou. Nada foi movimentado; vale decidir.' },
        `SELECT COUNT(*)::int AS count FROM manual_credits m WHERE m.status = 'PENDING_APPROVAL' AND m.created_at < NOW() - INTERVAL '3 days'`,
        `SELECT m.uuid, m.user_info_uuid, m.amount, m.created_by, m.created_at FROM manual_credits m WHERE m.status = 'PENDING_APPROVAL' AND m.created_at < NOW() - INTERVAL '3 days' ORDER BY m.created_at`));
    // Saque: o extrato da carteira tem de bater com a situação do pedido (reserva sempre; devolução só se recusado/cancelado).
    const wBad = `FROM wallet_withdrawals w WHERE NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_withdrawal_uuid = w.uuid AND h.event_type = 'WITHDRAWAL_REQUESTED' AND h.amount = -w.amount) OR (w.status IN ('REJECTED','CANCELLED') AND NOT EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_withdrawal_uuid = w.uuid AND h.event_type = 'WITHDRAWAL_REVERSED' AND h.amount = w.amount)) OR (w.status IN ('REQUESTED','PAID') AND EXISTS (SELECT 1 FROM user_item_history h WHERE h.related_withdrawal_uuid = w.uuid AND h.event_type = 'WITHDRAWAL_REVERSED')) OR (w.status = 'PAID' AND w.proof_path IS NULL)`;
    out.push(await finding(db,
        { code: 'SAQUE_SEM_EXTRATO_COERENTE', title: 'Saque com extrato incoerente com a situação do pedido', severity: 'erro',
          explanation: 'Todo saque precisa da linha de reserva na carteira; recusado/cancelado precisa da devolução; solicitado/pago não pode ter devolução; pago precisa de comprovante.' },
        `SELECT COUNT(*)::int AS count ${wBad}`,
        `SELECT w.uuid, w.user_info_uuid, w.amount, w.status, w.requested_at ${wBad} ORDER BY w.requested_at DESC`));
    out.push(await finding(db,
        { code: 'SAQUE_ATRASADO', title: 'Saque solicitado passou do prazo de pagamento', severity: 'info',
          explanation: 'Pedido ainda Solicitado depois do prazo mostrado ao usuário (2 dias úteis). O financeiro precisa pagar ou recusar.' },
        `SELECT COUNT(*)::int AS count FROM wallet_withdrawals w WHERE w.status = 'REQUESTED' AND w.due_at < NOW()`,
        `SELECT w.uuid, w.user_info_uuid, w.amount, w.requested_at, w.due_at FROM wallet_withdrawals w WHERE w.status = 'REQUESTED' AND w.due_at < NOW() ORDER BY w.due_at`));
    return out;
}

export function formatReport(findings: ReconciliationFinding[]): string {
    const label: Record<Severity, string> = { erro: 'ERRO   ', atencao: 'ATENÇÃO', info: 'INFO   ' };
    const lines: string[] = [];
    for (const f of findings) {
        lines.push(`${f.count === 0 ? 'OK     ' : label[f.severity]}  ${f.title}: ${f.count}`);
        if (f.count > 0) {
            lines.push(`          ${f.explanation}`);
            for (const s of f.samples.slice(0, 5)) lines.push(`          - ${JSON.stringify(s)}`);
            if (f.count > 5) lines.push(`          ... e mais ${f.count - 5} (veja o relatório completo com --json)`);
        }
    }
    return lines.join('\n');
}
