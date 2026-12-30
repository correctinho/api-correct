import { Request, Response } from 'express';
import { ConfirmOrderUseCase } from './confirm-order.usecase';
import { RejectOrderUseCase } from './reject-order.usecase';
import { CallCourierUseCase } from './call-courier.usecase';
import { ListBusinessOrdersUseCase, ListUserOrdersUseCase } from './list-orders.usecase';

export class OrderActionsController {
    constructor(
        private confirmOrder: ConfirmOrderUseCase,
        private rejectOrder: RejectOrderUseCase,
        private callCourierOrder: CallCourierUseCase,
        private listBusinessOrders: ListBusinessOrdersUseCase,
        private listUserOrders: ListUserOrdersUseCase,
    ) {}

    async listForBusiness(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.listBusinessOrders.execute({
                ownerUuid: req.companyUser.businessInfoUuid, status: req.query.status as string, page: Number(req.query.page), limit: Number(req.query.limit),
            });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao listar os pedidos.' });
        }
    }

    async listForUser(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.listUserOrders.execute({
                ownerUuid: req.appUser.user_info_uuid, status: req.query.status as string, page: Number(req.query.page), limit: Number(req.query.limit),
            });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao listar os pedidos.' });
        }
    }

    async confirm(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.confirmOrder.execute({ orderUuid: req.params.uuid, businessInfoUuid: req.companyUser.businessInfoUuid });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao confirmar o pedido.' });
        }
    }

    async callCourier(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.callCourierOrder.execute({ orderUuid: req.params.uuid, businessInfoUuid: req.companyUser.businessInfoUuid });
            return res.status(200).json(result);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({ error: err.message || 'Erro ao chamar o entregador.' });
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
