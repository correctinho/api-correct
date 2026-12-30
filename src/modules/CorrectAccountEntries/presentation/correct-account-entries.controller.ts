import { Request, Response } from 'express';
import { CorrectAccountEntriesUsecases } from '../application/correct-account-entries.usecases';

const fail = (res: Response, err: any) => res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });

export class CorrectAccountEntriesController {
  constructor(private usecases: CorrectAccountEntriesUsecases) {}

  async create(req: Request, res: Response) {
    try {
      const b = req.body ?? {};
      return res.status(201).json(await this.usecases.create({ admin_uuid: req.correctAdmin.correctAdminId, direction: b.direction, reason: b.reason, amount_cents: b.amount_cents, description: b.description, reference_date: b.reference_date }));
    } catch (err: any) { return fail(res, err); }
  }
  async list(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.list({ page: Number(req.query.page), limit: Number(req.query.limit) })); } catch (err: any) { return fail(res, err); }
  }
}
