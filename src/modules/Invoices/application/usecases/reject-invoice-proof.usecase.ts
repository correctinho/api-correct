import { CustomError } from '../../../../errors/custom.error';
import { IMailProvider } from '../../../../infra/providers/MailProvider/models/IMailProvider';
import { IInvoiceProofsRepository } from '../../domain/interfaces/invoice-proofs-repository.interface';

/** O admin da Correct recusa um comprovante em conferência, com motivo. A empresa é avisada por e-mail para reenviar. */
export class RejectInvoiceProofUsecase {
  constructor(private repo: IInvoiceProofsRepository, private mail: IMailProvider) {}

  async execute(input: { proof_uuid: string; reason: string; admin_uuid: string; now?: Date }) {
    const reason = (input.reason ?? '').toString().trim();
    if (reason.length < 5 || reason.length > 300) throw new CustomError('Informe o motivo da recusa (de 5 a 300 caracteres).', 400);
    const proof = await this.repo.findProof(input.proof_uuid);
    if (!proof) throw new CustomError('Comprovante não encontrado.', 404);
    if (proof.Invoice.status === 'PAID' || proof.Invoice.status === 'CANCELED') throw new CustomError('A fatura já foi encerrada; não há o que recusar.', 400);
    if (!(await this.repo.rejectPending(proof.uuid, input.admin_uuid, reason, input.now ?? new Date()))) {
      throw new CustomError('Este comprovante já foi analisado.', 400);
    }

    const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
    const body = `<div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; color: #222;">
      <h2 style="color: #00043e;">Comprovante da fatura recusado</h2>
      <p>O comprovante que você enviou para a fatura de <strong>${esc(proof.Invoice.reference_month)}</strong> não pôde ser confirmado.</p>
      <p><strong>Motivo:</strong> ${esc(reason)}</p>
      <p>Envie um novo comprovante pelo painel do empregador, na aba Faturas do benefício, ou fale com a equipe da Correct.</p>
      <hr style="border: none; border-top: 1px solid #eee; margin: 24px 0;"><p style="font-size: 12px; color: #777;">Este e-mail é automático.</p></div>`;
    // O aviso é um extra: a recusa já está gravada e o motivo aparece no painel mesmo se o e-mail falhar.
    for (const to of await this.repo.findFinanceEmails(proof.Invoice.business_info_uuid)) {
      await this.mail.sendMail({ to, subject: 'Comprovante da fatura recusado', body, from: { name: 'Correct', address: 'nao-responda@correct.com.br' } }).catch((e: any) => console.error('[InvoiceProof] e-mail falhou:', e?.message));
    }
    return { uuid: proof.uuid, status: 'REJECTED', reject_reason: reason };
  }
}
