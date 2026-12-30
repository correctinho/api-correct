import { Request, Response } from 'express';
import { SetPostpaidSuspensionUsecase } from '../../application/usecases/set-postpaid-suspension.usecase';
import { GetInvoiceAlertUsecase } from '../../application/usecases/get-invoice-alert.usecase';

export class InvoiceAlertController {
  constructor(private setSuspension: SetPostpaidSuspensionUsecase, private getAlert: GetInvoiceAlertUsecase) {}

  async setPostpaidSuspension(req: Request, res: Response): Promise<Response> {
    try {
      const result = await this.setSuspension.execute({
        business_info_uuid: req.params.uuid,
        suspended: req.body?.suspended,
        reason: req.body?.reason,
        admin_uuid: req.correctAdmin.correctAdminId,
      });
      return res.status(200).json(result);
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
    }
  }

  async alert(req: Request, res: Response): Promise<Response> {
    try {
      return res.status(200).json(await this.getAlert.execute({ business_info_uuid: req.companyUser.businessInfoUuid }));
    } catch (err: any) {
      return res.status(err.statusCode || 500).json({ error: err.statusCode ? err.message : 'Erro interno' });
    }
  }
}
