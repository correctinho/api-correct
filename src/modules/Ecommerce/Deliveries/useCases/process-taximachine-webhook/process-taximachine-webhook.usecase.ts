import { Prisma, DeliveryStatus, EcommerceOrderStatus } from '@prisma/client';
import { prismaClient } from '../../../../../infra/databases/prisma.config';
import { refundOrder, releaseOrderFunds } from '../../../Orders/services/order-settlement';

/**
 * Códigos de status da Machine que mudam o estado da entrega.
 * Os códigos AP (chegou ao local), ER (parada entregue), L e R são só avisos: ficam registrados, mas não mudam o status.
 */
const taxiMachineStatusMap: Record<string, DeliveryStatus> = {
    'D': DeliveryStatus.DISTRIBUTING,
    'G': DeliveryStatus.WAITING_ACCEPTANCE,
    'P': DeliveryStatus.PENDING,
    'N': DeliveryStatus.NOT_ANSWERED,
    'A': DeliveryStatus.ACCEPTED,
    'S': DeliveryStatus.ON_HOLD,
    'E': DeliveryStatus.IN_PROGRESS,
    'F': DeliveryStatus.FINISHED,
    'C': DeliveryStatus.CANCELLED,
    'U': DeliveryStatus.GROUPED,
};

const finalDeliveryStatuses: DeliveryStatus[] = [DeliveryStatus.FINISHED, DeliveryStatus.CANCELLED, DeliveryStatus.NOT_ANSWERED];

export type ProcessTaxiMachineWebhookResult =
    | 'APPLIED'          // mudou o status da entrega
    | 'RECORDED'         // evento só registrado (aviso sem mudança de status)
    | 'DUPLICATE'        // event_id já recebido antes
    | 'STALE'            // evento mais antigo que o último aplicado, ou entrega já finalizada/cancelada
    | 'DELIVERY_NOT_FOUND'
    | 'INVALID';

interface NormalizedEvent {
    requestId: string;
    statusCode?: string;
    statusLabel?: string;
    stopId?: string;
    eventId?: string;
    eventAt?: Date;
}

export class ProcessTaxiMachineWebhookUseCase {
    constructor() {}

    /** Aceita o formato atual (request_id/status_code) e o antigo (id/status), que a Machine vai desativar. */
    private normalize(payload: any): NormalizedEvent | null {
        if (payload?.request_id !== undefined && payload?.request_id !== null) {
            const eventAt = payload.datetime ? new Date(payload.datetime) : undefined;
            return {
                requestId: String(payload.request_id),
                statusCode: payload.status_code ? String(payload.status_code) : undefined,
                statusLabel: payload.status_label ? String(payload.status_label) : undefined,
                stopId: payload.stop_id !== undefined && payload.stop_id !== null ? String(payload.stop_id) : undefined,
                eventId: payload.event_id ? String(payload.event_id) : undefined,
                eventAt: eventAt && !isNaN(eventAt.getTime()) ? eventAt : undefined,
            };
        }
        if (payload?.id !== undefined && payload?.id !== null) {
            return { requestId: String(payload.id), statusCode: payload.status ? String(payload.status) : undefined };
        }
        return null;
    }

    async execute(payload: any): Promise<ProcessTaxiMachineWebhookResult> {
        const event = this.normalize(payload);
        if (!event) {
            console.error('Webhook da Machine recebido sem identificador da solicitação:', payload);
            return 'INVALID'; // responde 200 para a Machine não reenviar um evento que nunca vai funcionar
        }

        // Idempotência: o event_id é único; se já foi recebido, não faz nada.
        if (event.eventId && await prismaClient.deliveryWebhookEvent.findUnique({ where: { event_id: event.eventId }, select: { uuid: true } })) {
            return 'DUPLICATE';
        }

        try {
            // Registro do evento, atualização da entrega e liberação/estorno do dinheiro acontecem juntos:
            // se algo falhar, nada fica gravado e o reenvio da Machine é processado do zero.
            return await prismaClient.$transaction(async (tx) => {
                const delivery = await tx.delivery.findUnique({ where: { external_delivery_id: event.requestId } });

                if (event.eventId) {
                    await tx.deliveryWebhookEvent.create({
                        data: {
                            event_id: event.eventId,
                            request_id: event.requestId,
                            status_code: event.statusCode,
                            status_label: event.statusLabel,
                            stop_id: event.stopId,
                            event_at: event.eventAt,
                            payload: payload as Prisma.InputJsonValue,
                            delivery_uuid: delivery?.uuid,
                        },
                    });
                }

                if (!delivery) {
                    console.warn(`Entrega com external_delivery_id ${event.requestId} não encontrada no banco.`);
                    return 'DELIVERY_NOT_FOUND' as ProcessTaxiMachineWebhookResult;
                }

                const newStatus = event.statusCode ? taxiMachineStatusMap[event.statusCode] : undefined;
                if (!newStatus) {
                    if (event.statusCode && !['AP', 'ER', 'L', 'R'].includes(event.statusCode)) {
                        console.warn(`Status ${event.statusCode} da Machine desconhecido (entrega ${delivery.uuid}).`);
                    }
                    return 'RECORDED' as ProcessTaxiMachineWebhookResult;
                }

                // Eventos fora de ordem ou depois de a entrega terminar não podem desfazer o que já aconteceu.
                if (event.eventAt && delivery.last_event_at && event.eventAt < delivery.last_event_at) return 'STALE' as ProcessTaxiMachineWebhookResult;
                if (finalDeliveryStatuses.includes(delivery.status) && delivery.status !== newStatus) return 'STALE' as ProcessTaxiMachineWebhookResult;

                await tx.delivery.update({
                    where: { uuid: delivery.uuid },
                    data: { status: newStatus, last_event_at: event.eventAt ?? new Date() },
                });

                const orderUuid = delivery.ecommerce_order_uuid;
                const order = await tx.ecommerceOrder.findUnique({ where: { uuid: orderUuid }, select: { status: true } });
                if (!order) return 'APPLIED' as ProcessTaxiMachineWebhookResult;

                if (newStatus === DeliveryStatus.FINISHED) {
                    // Pedidos com dinheiro em custódia: repassa agora. Pedidos antigos (sem custódia): só marca como entregue.
                    const settled = await releaseOrderFunds(tx, orderUuid);
                    if (settled === 'NO_CUSTODY' && order.status !== EcommerceOrderStatus.CANCELED) {
                        await tx.ecommerceOrder.update({ where: { uuid: orderUuid }, data: { status: EcommerceOrderStatus.DELIVERED } });
                    }
                } else if (newStatus === DeliveryStatus.CANCELLED || newStatus === DeliveryStatus.NOT_ANSWERED) {
                    const reason = newStatus === DeliveryStatus.CANCELLED ? 'DELIVERY_CANCELLED' : 'NO_DRIVER_ACCEPTED';
                    const settled = await refundOrder(tx, orderUuid, reason);
                    if (settled === 'NO_CUSTODY' && order.status !== EcommerceOrderStatus.DELIVERED && order.status !== EcommerceOrderStatus.CANCELED) {
                        await tx.ecommerceOrder.update({ where: { uuid: orderUuid }, data: { status: EcommerceOrderStatus.CANCELED, canceled_at: new Date(), cancel_reason: reason } });
                    }
                } else if (newStatus === DeliveryStatus.IN_PROGRESS) {
                    const closed = order.status === EcommerceOrderStatus.DELIVERED || order.status === EcommerceOrderStatus.CANCELED;
                    if (!closed) {
                        await tx.ecommerceOrder.update({ where: { uuid: orderUuid }, data: { status: EcommerceOrderStatus.IN_TRANSIT } });
                    }
                }

                console.log(`Entrega ${delivery.uuid} (Machine ${event.requestId}) atualizada para ${newStatus}.`);
                return 'APPLIED' as ProcessTaxiMachineWebhookResult;
            }, { timeout: 20000 });
        } catch (err: any) {
            // Só a repetição do mesmo evento (chave única event_id) é "duplicado". Outra violação de unicidade dentro
            // da liquidação precisa falhar, para a Machine tentar de novo, e não ser engolida como duplicada.
            const target = String(Array.isArray(err?.meta?.target) ? err.meta.target.join(',') : err?.meta?.target ?? '');
            if (err?.code === 'P2002' && target.includes('event_id')) return 'DUPLICATE'; // duas entregas do mesmo evento ao mesmo tempo
            throw err;
        }
    }
}
