import { PrismaClient } from '@prisma/client';
import { CustomError } from '../../../../errors/custom.error';

// Relatório de uma fatura do empregador. É a ÚNICA fonte para o admin da Correct e para o RH:
// JSON, CSV e PDF saem destes mesmos dados (as linhas gravadas na hora da fatura), então o valor nunca diverge.

export interface InvoiceReportLine {
    transaction_uuid: string;
    employee_name: string;
    employee_document: string;
    employee_internal_code: string | null;
    item_name: string;
    store_name: string | null;
    sold_at: Date;
    amount: number; // centavos
    refunded_at: Date | null;
    refunded_amount: number | null; // centavos
}

export interface InvoiceReportEmployee {
    employee_name: string;
    employee_document: string;
    employee_internal_code: string | null;
    sales_count: number;
    total_amount: number; // centavos cobrados
    refunded_after_close_amount: number; // centavos devolvidos ao colaborador depois do fechamento (informativo)
}

export interface InvoiceReport {
    invoice: {
        uuid: string;
        business_info_uuid: string;
        company_name: string;
        company_document: string;
        timezone: string;
        reference_month: string;
        cycle_start_date: Date;
        cycle_end_date: Date;
        due_date: Date;
        status: string;
        paid_at: Date | null;
        total_amount: number; // centavos
    };
    employees: InvoiceReportEmployee[];
    lines: InvoiceReportLine[];
    refunded_after_close_total: number; // centavos
}

export class GetInvoiceReportUsecase {
    constructor(private db: Pick<PrismaClient, 'employerInvoice'>) {}

    /** `restrictToBusinessUuid`: o RH só enxerga faturas da própria empresa (o admin da Correct passa sem restrição). */
    async execute(invoiceUuid: string, restrictToBusinessUuid?: string): Promise<InvoiceReport> {
        const invoice = await this.db.employerInvoice.findUnique({
            where: { uuid: invoiceUuid },
            include: {
                BusinessInfo: { select: { fantasy_name: true, document: true, timezone: true } },
                Lines: { orderBy: [{ employee_name: 'asc' }, { sold_at: 'asc' }, { uuid: 'asc' }] },
            },
        });
        // Mesma resposta para "não existe" e "é de outra empresa": não revela que a fatura existe.
        if (!invoice || (restrictToBusinessUuid !== undefined && invoice.business_info_uuid !== restrictToBusinessUuid)) {
            throw new CustomError('Fatura não encontrada.', 404);
        }

        const byEmployee = new Map<string, InvoiceReportEmployee>();
        for (const l of invoice.Lines) {
            const key = l.user_info_uuid;
            const e = byEmployee.get(key) ?? {
                employee_name: l.employee_name, employee_document: l.employee_document, employee_internal_code: l.employee_internal_code,
                sales_count: 0, total_amount: 0, refunded_after_close_amount: 0,
            };
            e.sales_count += 1;
            e.total_amount += l.amount;
            e.refunded_after_close_amount += l.refunded_amount ?? 0;
            byEmployee.set(key, e);
        }

        return {
            invoice: {
                uuid: invoice.uuid,
                business_info_uuid: invoice.business_info_uuid,
                company_name: invoice.BusinessInfo.fantasy_name,
                company_document: invoice.BusinessInfo.document,
                timezone: invoice.BusinessInfo.timezone || 'America/Campo_Grande',
                reference_month: invoice.reference_month,
                cycle_start_date: invoice.cycle_start_date,
                cycle_end_date: invoice.cycle_end_date,
                due_date: invoice.due_date,
                status: invoice.status,
                paid_at: invoice.paid_at,
                total_amount: invoice.total_amount,
            },
            employees: [...byEmployee.values()].sort((a, b) => a.employee_name.localeCompare(b.employee_name, 'pt-BR')),
            lines: invoice.Lines.map((l) => ({
                transaction_uuid: l.transaction_uuid, employee_name: l.employee_name, employee_document: l.employee_document,
                employee_internal_code: l.employee_internal_code, item_name: l.item_name, store_name: l.store_name, sold_at: l.sold_at,
                amount: l.amount, refunded_at: l.refunded_at, refunded_amount: l.refunded_amount,
            })),
            refunded_after_close_total: invoice.Lines.reduce((s, l) => s + (l.refunded_amount ?? 0), 0),
        };
    }
}
