import { ICronJob } from '../../../infra/cron/ICronJob';
import { IDeliveryProvider } from '../../Ecommerce/Deliveries/IDeliveryProvider';
import { IEcommerceOrderRepository } from '../../Ecommerce/Orders/repositories/ecommerce-order.repository';
import { OrderNotifier } from '../../Ecommerce/Orders/services/order-notifier';

export interface ExpireEcommerceOrdersResult {
    expiredStoreTimeout: number;
    expiredPreparation: number;
    refundedNoDriver: number;
    failures: number;
    remindersSent: number;
    stuckWithoutDeliveryId: number;
}

/**
 * Roda a cada minuto (cron-job.org chama POST /cron/ecommerce/expire-orders).
 * 1. Pedido que a loja não confirmou no prazo: estorno total (STORE_TIMEOUT).
 * 2. Pedido aceito cuja loja não chamou o entregador no prazo do preparo: estorno total (PREPARATION_TIMEOUT).
 * 3. Entregador chamado e corrida que ninguém aceitou no prazo: cancela a corrida na Machine e estorna (NO_DRIVER_ACCEPTED).
 * 4. Lembrete à loja quando faltam poucos minutos do prazo (uma vez por pedido).
 * 5. Alerta interno de entregador chamado que continua sem id de corrida (uma vez por pedido).
 * Seguro para rodar em paralelo e repetido: o estorno é idempotente e os avisos são marcados no pedido.
 */
export class ExpireEcommerceOrdersJob implements ICronJob {
    name = 'ExpireEcommerceOrdersJob';
    schedule = '* * * * *';

    constructor(
        private orderRepository: IEcommerceOrderRepository,
        private deliveryProvider: IDeliveryProvider,
        private orderNotifier: OrderNotifier,
    ) {}

    async execute(): Promise<ExpireEcommerceOrdersResult> {
        const result: ExpireEcommerceOrdersResult = { expiredStoreTimeout: 0, expiredPreparation: 0, refundedNoDriver: 0, failures: 0, remindersSent: 0, stuckWithoutDeliveryId: 0 };
        const now = new Date();

        for (const uuid of await this.orderRepository.findExpiredAwaitingConfirmation(now)) {
            try {
                if ((await this.orderRepository.refund(uuid, 'STORE_TIMEOUT', ['AWAITING_STORE_CONFIRMATION'])) === 'DONE') result.expiredStoreTimeout++;
            } catch (err: any) {
                result.failures++;
                console.error(`[${this.name}] Falha ao estornar o pedido ${uuid} (prazo da loja):`, err?.message);
            }
        }

        for (const uuid of await this.orderRepository.findExpiredPreparation(now)) {
            try {
                // Só estorna se o entregador ainda não foi chamado (a checagem vai junto com o estorno, na mesma transação)
                if ((await this.orderRepository.refundBeforeCourier(uuid, 'PREPARATION_TIMEOUT')) === 'DONE') result.expiredPreparation++;
            } catch (err: any) {
                result.failures++;
                console.error(`[${this.name}] Falha ao estornar o pedido ${uuid} (prazo do preparo):`, err?.message);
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

        // Lembrete: faltam poucos minutos e a loja ainda não respondeu
        const remindMinutes = Number(process.env.DELIVERY_REMINDER_MINUTES) || 5;
        for (const uuid of await this.orderRepository.claimConfirmationReminders(now, remindMinutes)) {
            await this.orderNotifier.notifyReminder(uuid, remindMinutes);
            result.remindersSent++;
        }

        // Alerta interno: corrida aberta e id não gravado (o cron não consegue acompanhar esse pedido)
        const stuckCutoff = new Date(now.getTime() - 5 * 60 * 1000);
        for (const stuck of await this.orderRepository.claimStuckWithoutDeliveryId(stuckCutoff)) {
            console.error(`[${this.name}] ALERTA: pedido ${stuck.uuid} com entregador chamado há mais de 5 min sem id de corrida.`);
            await this.orderNotifier.notifyStuckWithoutDeliveryId(stuck.uuid, stuck.courier_called_at);
            result.stuckWithoutDeliveryId++;
        }

        console.log(`[${this.name}] prazo da loja: ${result.expiredStoreTimeout}; prazo do preparo: ${result.expiredPreparation}; sem entregador: ${result.refundedNoDriver}; lembretes: ${result.remindersSent}; presos sem id: ${result.stuckWithoutDeliveryId}; falhas: ${result.failures}`);
        return result;
    }
}
