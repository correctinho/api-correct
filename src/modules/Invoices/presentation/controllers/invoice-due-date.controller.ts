import { Request, Response } from 'express';
import { UpdateInvoiceDueDateUsecase } from '../../application/usecases/update-invoice-due-date.usecase';
import { UpdateCompanyInvoiceDueDaysUsecase } from '../../application/usecases/update-company-invoice-due-days.usecase';

export class InvoiceDueDateController {
  constructor(
    private updateInvoiceDueDate: UpdateInvoiceDueDateUsecase,
    private updateCompanyDueDays: UpdateCompanyInvoiceDueDaysUsecase,
  ) {}

  async setInvoiceDueDate(req: Request, res: Response): Promise<Response> {
    try {
      return res.status(200).json(await this.updateInvoiceDueDate.execute({ uuid: req.params.uuid, due_date: req.body?.due_date }));
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
    }
  }

  async setCompanyDueDays(req: Request, res: Response): Promise<Response> {
    try {
      return res.status(200).json(await this.updateCompanyDueDays.execute({ business_info_uuid: req.params.uuid, invoice_due_days: req.body?.invoice_due_days }));
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
    }
  }
}
