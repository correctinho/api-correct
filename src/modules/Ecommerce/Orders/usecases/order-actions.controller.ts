import { Request, Response } from 'express';
import { ConfirmOrderUseCase } from './confirm-order.usecase';
import { RejectOrderUseCase } from './reject-order.usecase';

export class OrderActionsController {
    constructor(private confirmOrder: ConfirmOrderUseCase, private rejectOrder: RejectOrderUseCase) {}

    async confirm(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.confirmOrder.execute({ orderUuid: req.params.uuid, businessInfoUuid: req.companyUser.businessInfoUuid });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao confirmar o pedido.' });
        }
    }

    async reject(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.rejectOrder.execute({ orderUuid: req.params.uuid, businessInfoUuid: req.companyUser.businessInfoUuid });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao recusar o pedido.' });
        }
    }
}
