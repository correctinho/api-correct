import { CustomError } from '../../../../errors/custom.error';
import { IStorage } from '../../../../infra/providers/storage/storage';
import { ISlackProvider } from '../../../../infra/providers/SlackProvider';
import { IInvoiceProofsRepository, MAX_PROOFS_PER_INVOICE, MAX_PROOF_SIZE_BYTES } from '../../domain/interfaces/invoice-proofs-repository.interface';

// Confere o conteúdo real do arquivo (o tipo informado pelo navegador pode ser falso).
export function detectProofMime(buf: Buffer): 'application/pdf' | 'image/jpeg' | 'image/png' | null {
  if (buf.length >= 5 && buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  return null;
}

const EXT: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };

/**
 * O empregador anexa o comprovante de pagamento de uma fatura em aberto (pendente ou vencida).
 * Regras: PDF/JPG/PNG até 5 MB; até 3 comprovantes em conferência por fatura; a fatura tem de ser da empresa de quem envia.
 * O arquivo vai para o bucket privado e a Correct é avisada no Slack. O pagamento só é dado como feito quando o admin confirma.
 */
export class UploadInvoiceProofUsecase {
  constructor(private repo: IInvoiceProofsRepository, private storage: IStorage, private slack: ISlackProvider) {}

  async execute(input: { business_info_uuid: string; user_uuid: string; invoice_uuid: string; file: { buffer: Buffer; originalname: string; size: number } }) {
    const invoice = await this.repo.findInvoice(input.invoice_uuid);
    // Fatura de outra empresa responde como inexistente: não revela que ela existe.
    if (!invoice || invoice.business_info_uuid !== input.business_info_uuid) throw new CustomError('Fatura não encontrada.', 404);
    if (invoice.status === 'PAID') throw new CustomError('Esta fatura já está paga.', 400);
    if (invoice.status === 'CANCELED') throw new CustomError('Esta fatura foi cancelada.', 400);

    const { file } = input;
    if (!file?.buffer?.length) throw new CustomError('Nenhum arquivo enviado.', 400);
    if (file.size > MAX_PROOF_SIZE_BYTES || file.buffer.length > MAX_PROOF_SIZE_BYTES) throw new CustomError('O arquivo é maior que 5 MB.', 400);
    const mime = detectProofMime(file.buffer);
    if (!mime) throw new CustomError('Formato não suportado. Envie PDF, JPG ou PNG.', 400);

    if ((await this.repo.countPending(invoice.uuid)) >= MAX_PROOFS_PER_INVOICE) {
      throw new CustomError(`Esta fatura já tem ${MAX_PROOFS_PER_INVOICE} comprovantes em conferência. Aguarde a análise da Correct.`, 400);
    }

    const stored = await this.storage.upload(
      { ...file, fieldname: 'file', encoding: '7bit', mimetype: mime, originalname: `fatura-${invoice.uuid}-${Date.now()}.${EXT[mime]}` } as any,
      'invoice-proofs',
      true,
      true // guarda o comprovante exatamente como foi enviado (não recomprime a imagem)
    );
    if (stored.error || !stored.data?.path) throw new CustomError('Falha ao salvar o comprovante. Tente novamente.', 500);

    const safeName = (file.originalname || `comprovante.${EXT[mime]}`).replace(/[^\w.\- ]+/g, '_').slice(0, 120);
    const proof = await this.repo.createIfUnderLimit(
      { invoice_uuid: invoice.uuid, business_info_uuid: invoice.business_info_uuid, file_path: stored.data.path, file_name: safeName, mime_type: mime, size_bytes: file.size, uploaded_by: input.user_uuid },
      MAX_PROOFS_PER_INVOICE
    );
    if (!proof) {
      await this.storage.delete(stored.data.path, true).catch(() => {});
      throw new CustomError(`Esta fatura já tem ${MAX_PROOFS_PER_INVOICE} comprovantes em conferência. Aguarde a análise da Correct.`, 400);
    }

    // O aviso é um extra: se o Slack falhar, o comprovante continua registrado.
    await this.slack.sendInvoiceProofAlert(invoice.fantasy_name, invoice.reference_month, invoice.uuid).catch((e: any) => console.error('[InvoiceProof] Slack falhou:', e?.message));
    return { uuid: proof.uuid, status: proof.status, file_name: proof.file_name, created_at: proof.created_at };
  }
}
