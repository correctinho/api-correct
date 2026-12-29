import { Request, Response } from 'express';
import { CashReconciliationUsecases } from '../application/cash-reconciliation.usecases';

const fail = (res: Response, err: any) => res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });

export class CashReconciliationController {
  constructor(private usecases: CashReconciliationUsecases) {}

  async create(req: Request, res: Response) {
    try {
      const b = req.body ?? {};
      return res.status(201).json(await this.usecases.create({ admin_uuid: req.correctAdmin.correctAdminId, reference_date: b.reference_date, bank_balance_cents: b.bank_balance_cents }));
    } catch (err: any) { return fail(res, err); }
  }
  async explain(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.explain({ uuid: req.params.uuid, admin_uuid: req.correctAdmin.correctAdminId, note: req.body?.note })); } catch (err: any) { return fail(res, err); }
  }
  async list(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.list({ page: Number(req.query.page), limit: Number(req.query.limit) })); } catch (err: any) { return fail(res, err); }
  }
}
