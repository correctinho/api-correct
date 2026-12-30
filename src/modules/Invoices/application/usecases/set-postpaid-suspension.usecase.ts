import { CustomError } from '../../../../errors/custom.error';
import { IInvoicesRepository } from '../../domain/interfaces/invoices-repository.interface';

/**
 * O admin da Correct suspende (ou libera) as compras NOVAS do pós-pago de uma empresa empregadora, por exemplo por fatura atrasada.
 * Não mexe em saldos, limites, compras já feitas nem faturas; o pré-pago e a carteira Correct dos colaboradores seguem normais.
 * Quem suspendeu, quando e por quê ficam gravados na empresa.
 */
export class SetPostpaidSuspensionUsecase {
  constructor(private invoicesRepository: IInvoicesRepository) {}

  async execute(input: { business_info_uuid: string; suspended: boolean; reason?: string; admin_uuid: string; now?: Date }) {
    if (typeof input.suspended !== 'boolean') throw new CustomError('Informe se é para suspender (true) ou liberar (false).', 400);
    const company = await this.invoicesRepository.findCompanySuspension(input.business_info_uuid);
    if (!company) throw new CustomError('Empresa não encontrada.', 404);
    if (!['empregador', 'empregador_comercio'].includes(company.business_type)) throw new CustomError('Só empresas empregadoras têm pós-pago.', 400);

    if (input.suspended) {
      const reason = (input.reason ?? '').trim();
      if (reason.length < 5 || reason.length > 300) throw new CustomError('Informe o motivo da suspensão (de 5 a 300 caracteres).', 400);
      if (company.postpaid_suspended_at) throw new CustomError('As compras do pós-pago desta empresa já estão suspensas.', 400);
      const at = input.now ?? new Date();
      await this.invoicesRepository.setPostpaidSuspension(input.business_info_uuid, { at, reason, by: input.admin_uuid });
      return { business_info_uuid: input.business_info_uuid, postpaid_suspended: true, postpaid_suspended_at: at, reason };
    }

    if (!company.postpaid_suspended_at) throw new CustomError('As compras do pós-pago desta empresa não estão suspensas.', 400);
    await this.invoicesRepository.setPostpaidSuspension(input.business_info_uuid, null);
    return { business_info_uuid: input.business_info_uuid, postpaid_suspended: false, postpaid_suspended_at: null, reason: null };
  }
}
