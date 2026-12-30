import { NextFunction, Request, Response } from 'express';
import { uploadInvoiceProof } from '../../../infra/shared/multer/multer-memory.config';
import { WithdrawalsUsecases } from '../application/withdrawals.usecases';

const fail = (res: Response, err: any) => res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });

/** Recebe o comprovante do Pix (campo "file") e responde 400 claro se for grande demais ou de formato errado. */
export function receiveWithdrawalProofFile(req: Request, res: Response, next: NextFunction) {
  uploadInvoiceProof.single('file')(req, res, (err: any) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'O arquivo é maior que 5 MB.' });
    return res.status(err.statusCode || 400).json({ error: err.statusCode ? err.message : 'Não foi possível ler o arquivo enviado.' });
  });
}

export class WithdrawalsController {
  constructor(private usecases: WithdrawalsUsecases) {}

  async request(req: Request, res: Response) {
    try {
      const b = req.body ?? {};
      const result = await this.usecases.request({ user_info_uuid: req.appUser.user_info_uuid, incoming_pin: b.incoming_pin ?? b.pin, existing_pin: req.appUser.transaction_pin, amount_cents: b.amount_cents, pix_key_type: b.pix_key_type, pix_key: b.pix_key });
      return res.status(201).json(result);
    } catch (err: any) { return fail(res, err); }
  }
  async listMine(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.listMine({ user_info_uuid: req.appUser.user_info_uuid })); } catch (err: any) { return fail(res, err); }
  }
  async cancel(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.cancel({ user_info_uuid: req.appUser.user_info_uuid, uuid: req.params.uuid })); } catch (err: any) { return fail(res, err); }
  }
  async adminList(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.adminList({ status: req.query.status as string, page: Number(req.query.page), limit: Number(req.query.limit) })); } catch (err: any) { return fail(res, err); }
  }
  async pay(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.pay({ uuid: req.params.uuid, admin_uuid: req.correctAdmin.correctAdminId, file: req.file })); } catch (err: any) { return fail(res, err); }
  }
  async reject(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.reject({ uuid: req.params.uuid, admin_uuid: req.correctAdmin.correctAdminId, reason: req.body?.reason })); } catch (err: any) { return fail(res, err); }
  }
}
