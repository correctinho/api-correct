import { ICronJob } from '../../../infra/cron/ICronJob';
import { IDeliveryProvider } from '../../Ecommerce/Deliveries/IDeliveryProvider';
import { IEcommerceOrderRepository } from '../../Ecommerce/Orders/repositories/ecommerce-order.repository';

export interface ExpireEcommerceOrdersResult {
    expiredStoreTimeout: number;
    refundedNoDriver: number;
    failures: number;
}

/**
 * Roda a cada minuto (cron-job.org chama POST /cron/ecommerce/expire-orders).
 * 1. Pedido que a loja não confirmou no prazo: estorno total (STORE_TIMEOUT).
 * 2. Pedido confirmado cuja corrida ninguém aceitou no prazo: cancela a corrida na Machine e estorna (NO_DRIVER_ACCEPTED).
 * Seguro para rodar em paralelo e repetido: o estorno é idempotente.
 */
export class ExpireEcommerceOrdersJob implements ICronJob {
    name = 'ExpireEcommerceOrdersJob';
    schedule = '* * * * *';

    constructor(private orderRepository: IEcommerceOrderRepository, private deliveryProvider: IDeliveryProvider) {}

    async execute(): Promise<ExpireEcommerceOrdersResult> {
        const result: ExpireEcommerceOrdersResult = { expiredStoreTimeout: 0, refundedNoDriver: 0, failures: 0 };
        const now = new Date();

        for (const uuid of await this.orderRepository.findExpiredAwaitingConfirmation(now)) {
            try {
                if ((await this.orderRepository.refund(uuid, 'STORE_TIMEOUT', ['AWAITING_STORE_CONFIRMATION'])) === 'DONE') result.expiredStoreTimeout++;
            } catch (err: any) {
                result.failures++;
                console.error(`[${this.name}] Falha ao estornar o pedido ${uuid} (prazo da loja):`, err?.message);
            }
        }

        const acceptMinutes = Number(process.env.DELIVERY_ACCEPT_TIMEOUT_MINUTES) || 20;
        const cutoff = new Date(now.getTime() - acceptMinutes * 60 * 1000);
        for (const order of await this.orderRepository.findDispatchedWithoutDriver(cutoff)) {
            try {
                // Só estorna se a Machine confirmou o cancelamento; se ela recusar (ex.: um entregador acabou de aceitar), tenta de novo depois.
                await this.deliveryProvider.cancelDelivery(order.external_delivery_id);
                if ((await this.orderRepository.refund(order.uuid, 'NO_DRIVER_ACCEPTED', ['PREPARING'])) === 'DONE') result.refundedNoDriver++;
            } catch (err: any) {
                result.failures++;
                console.error(`[${this.name}] Não foi possível cancelar/estornar o pedido ${order.uuid}:`, err?.message);
            }
        }

        console.log(`[${this.name}] prazo da loja: ${result.expiredStoreTimeout}; sem entregador: ${result.refundedNoDriver}; falhas: ${result.failures}`);
        return result;
    }
}
