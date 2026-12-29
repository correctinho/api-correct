import { fromZonedTime } from 'date-fns-tz';
import { CustomError } from '../../../../errors/custom.error';
import { IInvoicesRepository } from '../../domain/interfaces/invoices-repository.interface';

/**
 * O admin ajusta o vencimento de uma fatura (ex.: para bater com a data do boleto ou do Pix emitido à mão).
 * É uma referência interna: o vencimento de verdade (boleto) é o do documento emitido.
 * Data nova no futuro tira a fatura de "vencida"; data já passada deixa o status como está (a rotina diária marca "vencida").
 */
export class UpdateInvoiceDueDateUsecase {
  constructor(private invoicesRepository: IInvoicesRepository) {}

  async execute(input: { uuid: string; due_date: string; now?: Date }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.due_date ?? '')) throw new CustomError('Informe a data no formato AAAA-MM-DD.', 400);
    const [y, m, d] = input.due_date.split('-').map(Number);
    const check = new Date(Date.UTC(y, m - 1, d));
    if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) throw new CustomError('Data inválida.', 400);

    const invoice = await this.invoicesRepository.findWithLinesById(input.uuid);
    if (!invoice) throw new CustomError('Fatura não encontrada', 404);
    if (invoice.status === 'PAID' || invoice.status === 'CANCELED') {
      throw new CustomError('Só é possível mudar o vencimento de fatura em aberto (pendente ou vencida).', 400);
    }

    // A data vale até o fim do dia, no fuso da empresa.
    const dueDate = fromZonedTime(`${input.due_date}T23:59:59.999`, invoice.BusinessInfo.timezone || 'America/Campo_Grande');
    const status = dueDate.getTime() > (input.now ?? new Date()).getTime() ? 'PENDING' : invoice.status;
    const updated = await this.invoicesRepository.setInvoiceDueDate(input.uuid, dueDate, status as 'PENDING' | 'OVERDUE');
    if (!updated) throw new CustomError('Esta fatura não está mais em aberto.', 400);
    return { uuid: updated.uuid, due_date: updated.due_date, status: updated.status };
  }
}
