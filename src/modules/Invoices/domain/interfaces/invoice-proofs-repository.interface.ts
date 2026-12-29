import { EmployerInvoiceProof } from '@prisma/client';

export const MAX_PROOFS_PER_INVOICE = 3; // comprovantes em conferência ao mesmo tempo, por fatura
export const MAX_PROOF_SIZE_BYTES = 5 * 1024 * 1024;

export interface InvoiceForProof {
  uuid: string;
  business_info_uuid: string;
  reference_month: string;
  status: string;
  fantasy_name: string;
}

export interface IInvoiceProofsRepository {
  findInvoice(uuid: string): Promise<InvoiceForProof | null>;
  countPending(invoiceUuid: string): Promise<number>;
  /** Cria o comprovante já respeitando o limite, sem deixar duas requisições simultâneas passarem dele. Devolve null se o limite já foi atingido. */
  createIfUnderLimit(data: Omit<EmployerInvoiceProof, 'uuid' | 'status' | 'created_at' | 'reviewed_by' | 'reviewed_at' | 'reject_reason'>, limit: number): Promise<EmployerInvoiceProof | null>;
  listByInvoice(invoiceUuid: string): Promise<EmployerInvoiceProof[]>;
  findProof(uuid: string): Promise<(EmployerInvoiceProof & { Invoice: { status: string; reference_month: string; business_info_uuid: string } }) | null>;
  /** Recusa só se ainda estiver em conferência. Devolve false se outro admin já decidiu. */
  rejectPending(uuid: string, adminUuid: string, reason: string, now: Date): Promise<boolean>;
  /** Administradores e usuários ativos com Financeiro da empresa (quem recebe os avisos). */
  findFinanceEmails(businessInfoUuid: string): Promise<string[]>;
}
