import { CustomError } from '../../../../errors/custom.error';
import { IEcommerceOrderRepository } from '../repositories/ecommerce-order.repository';

/** A loja recusa o pedido: o valor volta inteiro ao cliente. */
export class RejectOrderUseCase {
    constructor(private orderRepository: IEcommerceOrderRepository) {}

    async execute(input: { orderUuid: string; businessInfoUuid: string }): Promise<{ order_uuid: string; status: string }> {
        const order = await this.orderRepository.findOrder(input.orderUuid);
        if (!order || order.business_info_uuid !== input.businessInfoUuid) {
            throw new CustomError('Pedido não encontrado.', 404);
        }
        // Depois de aceitar, a loja ainda pode cancelar (faltou ingrediente, por exemplo), mas só antes de chamar o entregador.
        if (order.status === 'PREPARING') {
            if (order.courier_called_at) throw new CustomError('O entregador já foi chamado: não é possível cancelar por aqui.', 409);
            const preparing = await this.orderRepository.refundBeforeCourier(order.uuid, 'STORE_REJECTED');
            if (preparing !== 'DONE') throw new CustomError('Este pedido já foi processado.', 409);
            return { order_uuid: order.uuid, status: 'CANCELED' };
        }
        if (order.status !== 'AWAITING_STORE_CONFIRMATION') {
            throw new CustomError('Só é possível recusar um pedido que aguarda confirmação ou está em preparo.', 409);
        }
        const result = await this.orderRepository.refund(order.uuid, 'STORE_REJECTED', ['AWAITING_STORE_CONFIRMATION']);
        if (result !== 'DONE') throw new CustomError('Este pedido já foi processado.', 409);
        return { order_uuid: order.uuid, status: 'CANCELED' };
    }
}
