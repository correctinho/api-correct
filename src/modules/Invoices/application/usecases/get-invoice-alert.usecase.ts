import { IInvoicesRepository } from '../../domain/interfaces/invoices-repository.interface';

/** Dados do aviso de fatura vencida / compras suspensas mostrado no painel do empregador (só para quem tem Financeiro). */
export class GetInvoiceAlertUsecase {
  constructor(private invoicesRepository: IInvoicesRepository) {}

  async execute(input: { business_info_uuid: string }) {
    const a = await this.invoicesRepository.getCompanyInvoiceAlert(input.business_info_uuid);
    return {
      has_overdue: a.overdue_count > 0,
      overdue_count: a.overdue_count,
      overdue_amount_cents: a.overdue_amount_cents,
      oldest_due_date: a.oldest_due_date,
      timezone: a.timezone,
      postpaid_suspended: a.postpaid_suspended_at !== null,
    };
  }
}
