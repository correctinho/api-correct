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
  payInvoice(uuid: string): Promise<EmployerInvoice>;
}
