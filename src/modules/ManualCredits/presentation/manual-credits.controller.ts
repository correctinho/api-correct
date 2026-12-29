import { Request, Response } from 'express';
import { ManualCreditsUsecases } from '../application/manual-credits.usecases';

const fail = (res: Response, err: any) => res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });

export class ManualCreditsController {
  constructor(private usecases: ManualCreditsUsecases) {}

  async create(req: Request, res: Response) {
    try {
      const b = req.body ?? {};
      const result = await this.usecases.create({ admin_uuid: req.correctAdmin.correctAdminId, user_info_uuid: b.user_info_uuid, amount_cents: b.amount_cents, reason: b.reason, description: b.description });
      return res.status(result.status === 'COMPLETED' ? 201 : 202).json(result);
    } catch (err: any) { return fail(res, err); }
  }

  async approve(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.approve({ uuid: req.params.uuid, admin_uuid: req.correctAdmin.correctAdminId })); } catch (err: any) { return fail(res, err); }
  }

  async reject(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.reject({ uuid: req.params.uuid, admin_uuid: req.correctAdmin.correctAdminId, reason: req.body?.reason })); } catch (err: any) { return fail(res, err); }
  }

  async list(req: Request, res: Response) {
    try { return res.status(200).json(await this.usecases.list({ admin_uuid: req.correctAdmin.correctAdminId, status: req.query.status as string, page: Number(req.query.page), limit: Number(req.query.limit) })); } catch (err: any) { return fail(res, err); }
  }

  async report(req: Request, res: Response) {
    try {
      const month = String(req.query.month ?? '');
      if (req.query.format === 'csv') {
        const csv = await this.usecases.monthlyReportCsv(month);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="creditos-manuais-${month}.csv"`);
        return res.status(200).send(csv);
      }
      return res.status(200).json(await this.usecases.monthlyReport(month));
    } catch (err: any) { return fail(res, err); }
  }
}
