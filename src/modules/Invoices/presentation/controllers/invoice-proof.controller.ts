import { NextFunction, Request, Response } from 'express';
import { uploadInvoiceProof } from '../../../../infra/shared/multer/multer-memory.config';
import { UploadInvoiceProofUsecase } from '../../application/usecases/upload-invoice-proof.usecase';
import { ListInvoiceProofsUsecase } from '../../application/usecases/list-invoice-proofs.usecase';
import { RejectInvoiceProofUsecase } from '../../application/usecases/reject-invoice-proof.usecase';

const fail = (res: Response, err: any) => res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });

/** Recebe o arquivo (campo "file") e devolve 400 com mensagem clara se for grande demais ou de formato errado. */
export function receiveInvoiceProofFile(req: Request, res: Response, next: NextFunction) {
  uploadInvoiceProof.single('file')(req, res, (err: any) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'O arquivo é maior que 5 MB.' });
    return res.status(err.statusCode || 400).json({ error: err.statusCode ? err.message : 'Não foi possível ler o arquivo enviado.' });
  });
}

export class InvoiceProofController {
  constructor(private upload: UploadInvoiceProofUsecase, private list: ListInvoiceProofsUsecase, private reject: RejectInvoiceProofUsecase) {}

  async uploadByCompany(req: Request, res: Response) {
    try {
      if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
      const result = await this.upload.execute({
        business_info_uuid: req.companyUser.businessInfoUuid,
        user_uuid: req.companyUser.companyUserId,
        invoice_uuid: req.params.uuid,
        file: req.file,
      });
      return res.status(201).json(result);
    } catch (err: any) { return fail(res, err); }
  }

  async listByCompany(req: Request, res: Response) {
    try {
      return res.status(200).json(await this.list.execute({ invoice_uuid: req.params.uuid, business_info_uuid: req.companyUser.businessInfoUuid }));
    } catch (err: any) { return fail(res, err); }
  }

  async listByAdmin(req: Request, res: Response) {
    try {
      return res.status(200).json(await this.list.execute({ invoice_uuid: req.params.uuid, admin: true }));
    } catch (err: any) { return fail(res, err); }
  }

  async rejectByAdmin(req: Request, res: Response) {
    try {
      return res.status(200).json(await this.reject.execute({ proof_uuid: req.params.uuid, reason: req.body?.reason, admin_uuid: req.correctAdmin.correctAdminId }));
    } catch (err: any) { return fail(res, err); }
  }
}
