import { CustomError } from '../../../../errors/custom.error';
import { IStorage } from '../../../../infra/providers/storage/storage';
import { IInvoiceProofsRepository } from '../../domain/interfaces/invoice-proofs-repository.interface';

/**
 * Comprovantes de uma fatura. A empresa vê só os da própria fatura (status, data e motivo da recusa).
 * O admin da Correct vê de qualquer fatura e recebe também um link temporário (15 min) para abrir o arquivo.
 */
export class ListInvoiceProofsUsecase {
  constructor(private repo: IInvoiceProofsRepository, private storage: IStorage) {}

  async execute(input: { invoice_uuid: string; business_info_uuid?: string; admin?: boolean }) {
    const invoice = await this.repo.findInvoice(input.invoice_uuid);
    if (!invoice || (!input.admin && invoice.business_info_uuid !== input.business_info_uuid)) throw new CustomError('Fatura não encontrada.', 404);
    const proofs = await this.repo.listByInvoice(invoice.uuid);
    return Promise.all(
      proofs.map(async (p) => ({
        uuid: p.uuid,
        file_name: p.file_name,
        mime_type: p.mime_type,
        size_bytes: p.size_bytes,
        status: p.status,
        created_at: p.created_at,
        reviewed_at: p.reviewed_at,
        reject_reason: p.reject_reason,
        ...(input.admin ? { url: this.storage.getPresignedUrl ? await this.storage.getPresignedUrl(p.file_path).catch(() => null) : null } : {}),
      }))
    );
  }
}
