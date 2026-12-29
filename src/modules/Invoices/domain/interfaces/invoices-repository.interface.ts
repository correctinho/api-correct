import { EmployerInvoice, Prisma } from "@prisma/client";
import { ListInvoicesInputDTO } from "../../application/dtos/list-invoices.dto";

/** Fatura com empresa e linhas (a "foto" das vendas cobradas), na ordem usada pelos relatórios. */
export type InvoiceWithLines = Prisma.EmployerInvoiceGetPayload<{
  include: { BusinessInfo: { select: { fantasy_name: true; document: true; timezone: true } }; Lines: true };
}>;

export interface IInvoicesRepository {
  findWithLinesById(uuid: string): Promise<InvoiceWithLines | null>;
  listInvoices(filters: ListInvoicesInputDTO): Promise<{ data: any[], count: number }>;
  findInvoiceById(uuid: string): Promise<EmployerInvoice | null>;
  /** Marca como paga (só pendente/vencida), grava quem confirmou e aprova os comprovantes em conferência, tudo junto. */
  payInvoice(uuid: string, adminUuid?: string): Promise<EmployerInvoice>;
  /** Troca o vencimento da fatura e o status (PENDING/OVERDUE) de forma condicional: só vale para fatura ainda em aberto. Devolve null se ela já não estiver em aberto. */
  setInvoiceDueDate(uuid: string, dueDate: Date, status: 'PENDING' | 'OVERDUE'): Promise<EmployerInvoice | null>;
  findCompanyForInvoicing(businessInfoUuid: string): Promise<{ uuid: string; timezone: string; invoice_due_days: number; business_type: string } | null>;
  setCompanyInvoiceDueDays(businessInfoUuid: string, days: number): Promise<void>;
  /** Suspende (dados) ou libera (null) as compras novas do pós-pago da empresa. */
  setPostpaidSuspension(businessInfoUuid: string, suspension: { at: Date; reason: string; by: string } | null): Promise<void>;
  findCompanySuspension(businessInfoUuid: string): Promise<{ business_type: string; postpaid_suspended_at: Date | null } | null>;
  /** Faturas vencidas (em aberto com o prazo passado) da empresa e estado da suspensão, para o aviso no painel do empregador. */
  getCompanyInvoiceAlert(businessInfoUuid: string): Promise<{ overdue_count: number; overdue_amount_cents: number; oldest_due_date: Date | null; timezone: string; postpaid_suspended_at: Date | null }>;
}
