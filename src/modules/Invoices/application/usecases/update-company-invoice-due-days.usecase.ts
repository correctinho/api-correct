import { CustomError } from '../../../../errors/custom.error';
import { IInvoicesRepository } from '../../domain/interfaces/invoices-repository.interface';

export const MAX_INVOICE_DUE_DAYS = 90;

/** Define, por empresa, quantos dias corridos após o fechamento do ciclo a fatura vence. Vale só para as próximas faturas. */
export class UpdateCompanyInvoiceDueDaysUsecase {
  constructor(private invoicesRepository: IInvoicesRepository) {}

  async execute(input: { business_info_uuid: string; invoice_due_days: number }) {
    const days = input.invoice_due_days;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 0 || days > MAX_INVOICE_DUE_DAYS) {
      throw new CustomError(`O prazo deve ser um número inteiro de 0 a ${MAX_INVOICE_DUE_DAYS} dias.`, 400);
    }
    const company = await this.invoicesRepository.findCompanyForInvoicing(input.business_info_uuid);
    if (!company) throw new CustomError('Empresa não encontrada.', 404);
    if (!['empregador', 'empregador_comercio'].includes(company.business_type)) throw new CustomError('Só empresas empregadoras têm fatura.', 400);
    await this.invoicesRepository.setCompanyInvoiceDueDays(input.business_info_uuid, days);
    return { business_info_uuid: input.business_info_uuid, invoice_due_days: days };
  }
}
