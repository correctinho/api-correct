import { CustomError } from '../../../../errors/custom.error';
import { IEcommerceOrderRepository } from '../repositories/ecommerce-order.repository';

/** Minutos que a loja tem, depois de aceitar, para chamar o entregador (ECOMMERCE_PREPARATION_MINUTES, padrão 60). */
export function preparationMinutes(): number {
    const n = parseInt(process.env.ECOMMERCE_PREPARATION_MINUTES || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 60;
}

/**
 * A loja aceita o pedido e começa a preparar. A corrida NÃO é aberta aqui: a loja chama o entregador
 * depois, quando o pedido estiver quase pronto (ver CallCourierUseCase).
 */
export class ConfirmOrderUseCase {
    constructor(private orderRepository: IEcommerceOrderRepository) {}

    async execute(input: { orderUuid: string; businessInfoUuid: string }): Promise<{ order_uuid: string; status: string; preparation_deadline: Date }> {
        const order = await this.orderRepository.findOrder(input.orderUuid);
        if (!order || order.business_info_uuid !== input.businessInfoUuid) {
            throw new CustomError('Pedido não encontrado.', 404);
        }
        if (order.status !== 'AWAITING_STORE_CONFIRMATION') {
            throw new CustomError('Este pedido não está aguardando confirmação.', 409);
        }

        const now = new Date();
        if (!order.confirmation_deadline || order.confirmation_deadline <= now) {
            await this.orderRepository.refund(order.uuid, 'STORE_TIMEOUT', ['AWAITING_STORE_CONFIRMATION']);
            throw new CustomError('O prazo para confirmar o pedido terminou. O pedido foi cancelado e o valor devolvido ao cliente.', 409);
        }

        const preparationDeadline = new Date(now.getTime() + preparationMinutes() * 60 * 1000);
        if (!(await this.orderRepository.claimConfirmation(order.uuid, now, preparationDeadline))) {
            throw new CustomError('Este pedido não está mais aguardando confirmação.', 409);
        }
        return { order_uuid: order.uuid, status: 'PREPARING', preparation_deadline: preparationDeadline };
    }
}
