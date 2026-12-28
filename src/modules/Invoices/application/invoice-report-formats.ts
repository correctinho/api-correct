import { formatInTimeZone } from 'date-fns-tz';
import { InvoiceReport } from './usecases/get-invoice-report.usecase';

// Formatos de saída do relatório da fatura (CSV para a folha/Excel brasileiro e HTML para o PDF).

const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const decimal = (cents: number) => (cents / 100).toFixed(2).replace('.', ','); // 1234,50 (sem milhar, fácil de importar)
const day = (d: Date, tz: string) => formatInTimeZone(d, tz, 'dd/MM/yyyy');
const dateTime = (d: Date, tz: string) => formatInTimeZone(d, tz, 'dd/MM/yyyy HH:mm');
const maskDoc = (doc: string) => (doc.length === 11 ? `${doc.slice(0, 3)}.${doc.slice(3, 6)}.${doc.slice(6, 9)}-${doc.slice(9)}` : doc);

/** Texto de planilha: aspas se preciso e neutraliza fórmulas (=, +, -, @) que o Excel executaria. */
export function csvCell(value: string | number | null | undefined): string {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text) && typeof value === 'string') text = `'${text}`;
    return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const row = (cells: Array<string | number | null | undefined>) => cells.map(csvCell).join(';');

/**
 * CSV para o Excel brasileiro: separador `;`, vírgula decimal, UTF-8 com BOM (acentos certos), quebra CRLF.
 * - 'resumo': uma linha por colaborador (é o que a folha de pagamento importa).
 * - 'detalhe': uma linha por venda.
 */
export function buildInvoiceCsv(report: InvoiceReport, kind: 'resumo' | 'detalhe'): string {
    const tz = report.invoice.timezone;
    const lines: string[] = [];
    if (kind === 'resumo') {
        lines.push(row(['Matrícula', 'CPF', 'Colaborador', 'Vendas', 'Valor cobrado (R$)', 'Estornado após o fechamento (R$)']));
        for (const e of report.employees) {
            lines.push(row([e.employee_internal_code, maskDoc(e.employee_document), e.employee_name, e.sales_count, decimal(e.total_amount), decimal(e.refunded_after_close_amount)]));
        }
        lines.push(row(['', '', 'TOTAL', report.lines.length, decimal(report.invoice.total_amount), decimal(report.refunded_after_close_total)]));
    } else {
        lines.push(row(['Data da venda', 'Matrícula', 'CPF', 'Colaborador', 'Benefício', 'Loja', 'Valor (R$)', 'Estornado após o fechamento (R$)', 'Estornado em']));
        for (const l of report.lines) {
            lines.push(row([dateTime(l.sold_at, tz), l.employee_internal_code, maskDoc(l.employee_document), l.employee_name, l.item_name, l.store_name, decimal(l.amount), l.refunded_amount ? decimal(l.refunded_amount) : '', l.refunded_at ? dateTime(l.refunded_at, tz) : '']));
        }
        lines.push(row(['', '', '', '', '', 'TOTAL', decimal(report.invoice.total_amount), decimal(report.refunded_after_close_total), '']));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const esc = (s: string | null | undefined) => (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const STATUS: Record<string, string> = { PENDING: 'Pendente', PAID: 'Paga', OVERDUE: 'Vencida', CANCELED: 'Cancelada' };

/** Demonstrativo da fatura em HTML (vira PDF no navegador sem tela). Todo texto vindo do banco é escapado. */
export function buildInvoiceHtml(report: InvoiceReport): string {
    const { invoice } = report;
    const tz = invoice.timezone;
    const employeeRows = report.employees.map((e) => `<tr><td>${esc(e.employee_internal_code)}</td><td>${esc(maskDoc(e.employee_document))}</td><td>${esc(e.employee_name)}</td><td class="n">${e.sales_count}</td><td class="n">${brl(e.total_amount)}</td><td class="n">${e.refunded_after_close_amount ? brl(e.refunded_after_close_amount) : '-'}</td></tr>`).join('');
    const saleRows = report.lines.map((l) => `<tr><td>${dateTime(l.sold_at, tz)}</td><td>${esc(l.employee_name)}</td><td>${esc(l.item_name)}</td><td>${esc(l.store_name)}</td><td class="n">${brl(l.amount)}</td><td>${l.refunded_at ? `Estornada em ${day(l.refunded_at, tz)}` : ''}</td></tr>`).join('');
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><style>
body{font-family:Arial,Helvetica,sans-serif;font-size:11px;color:#222;margin:0}
h1{font-size:18px;margin:0 0 4px}h2{font-size:13px;margin:18px 0 6px}
.box{border:1px solid #ccc;padding:8px 10px;margin-bottom:8px}
table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ddd;padding:4px 5px;text-align:left}th{background:#f2f2f2}
.n{text-align:right;white-space:nowrap}.total{font-weight:bold;font-size:13px}.note{color:#555;margin-top:6px}
</style></head><body>
<h1>Demonstrativo da fatura ${esc(invoice.reference_month)}</h1>
<div class="box"><b>${esc(invoice.company_name)}</b> - CNPJ ${esc(invoice.company_document)}<br>
Ciclo: ${day(invoice.cycle_start_date, tz)} a ${day(invoice.cycle_end_date, tz)} &nbsp;|&nbsp; Vencimento: ${day(invoice.due_date, tz)} &nbsp;|&nbsp; Situação: ${esc(STATUS[invoice.status] ?? invoice.status)}${invoice.paid_at ? ` em ${day(invoice.paid_at, tz)}` : ''}<br>
<span class="total">Total: ${brl(invoice.total_amount)}</span> (${plural(report.lines.length, 'venda', 'vendas')}, ${plural(report.employees.length, 'colaborador', 'colaboradores')})</div>
<h2>Resumo por colaborador</h2>
<table><tr><th>Matrícula</th><th>CPF</th><th>Colaborador</th><th class="n">Vendas</th><th class="n">Valor cobrado</th><th class="n">Estornado após o fechamento</th></tr>${employeeRows}
<tr class="total"><td colspan="4">Total</td><td class="n">${brl(invoice.total_amount)}</td><td class="n">${report.refunded_after_close_total ? brl(report.refunded_after_close_total) : '-'}</td></tr></table>
${report.refunded_after_close_total ? '<p class="note">Valores estornados após o fechamento do ciclo foram devolvidos pela Correct ao colaborador. A fatura não é alterada: o valor cobrado é o do fechamento.</p>' : ''}
<h2>Detalhe das vendas</h2>
<table><tr><th>Data</th><th>Colaborador</th><th>Benefício</th><th>Loja</th><th class="n">Valor</th><th>Observação</th></tr>${saleRows}</table>
</body></html>`;
}
