import { prismaClient } from '../../../../infra/databases/prisma.config';
import { EcommerceOrderStatus } from '@prisma/client';
import { refundOrder, CancelReason, OrderStatusChangedError, SettlementResult } from '../services/order-settlement';
import { IEcommerceOrderRepository, OrderForActions } from './ecommerce-order.repository';

export class EcommerceOrderPrismaRepository implements IEcommerceOrderRepository {
    async findOrder(uuid: string): Promise<OrderForActions | null> {
        return prismaClient.ecommerceOrder.findUnique({
            where: { uuid },
            select: { uuid: true, business_info_uuid: true, user_info_uuid: true, status: true, confirmation_deadline: true },
        });
    }

    async claimConfirmation(uuid: string, now: Date): Promise<boolean> {
        const r = await prismaClient.ecommerceOrder.updateMany({
            where: { uuid, status: 'AWAITING_STORE_CONFIRMATION', confirmation_deadline: { gt: now } },
            data: { status: 'PREPARING', confirmed_at: now },
        });
        return r.count === 1;
    }

    async revertConfirmation(uuid: string): Promise<void> {
        await prismaClient.ecommerceOrder.updateMany({
            where: { uuid, status: 'PREPARING', Delivery: { external_delivery_id: null } },
            data: { status: 'AWAITING_STORE_CONFIRMATION', confirmed_at: null },
        });
    }

    async setDeliveryExternalId(uuid: string, externalDeliveryId: string): Promise<void> {
        await prismaClient.delivery.update({ where: { ecommerce_order_uuid: uuid }, data: { external_delivery_id: externalDeliveryId } });
    }

    async refund(uuid: string, reason: CancelReason, onlyIfStatusIn?: string[]): Promise<SettlementResult> {
        try {
            return await prismaClient.$transaction((tx) => refundOrder(tx, uuid, reason, onlyIfStatusIn as EcommerceOrderStatus[] | undefined), { timeout: 20000 });
        } catch (err) {
            if (err instanceof OrderStatusChangedError) return 'NOT_ALLOWED';
            throw err;
        }
    }

    async findExpiredAwaitingConfirmation(now: Date): Promise<string[]> {
        const rows = await prismaClient.ecommerceOrder.findMany({
            where: { status: 'AWAITING_STORE_CONFIRMATION', confirmation_deadline: { lt: now } },
            select: { uuid: true },
            take: 200,
        });
        return rows.map((r) => r.uuid);
    }

    async findDispatchedWithoutDriver(confirmedBefore: Date) {
        const rows = await prismaClient.ecommerceOrder.findMany({
            where: {
                status: 'PREPARING',
                confirmed_at: { lt: confirmedBefore },
                Delivery: { external_delivery_id: { not: null }, status: { in: ['PENDING', 'DISTRIBUTING', 'WAITING_ACCEPTANCE'] } },
            },
            select: { uuid: true, Delivery: { select: { external_delivery_id: true } } },
            take: 200,
        });
        return rows.map((r) => ({ uuid: r.uuid, external_delivery_id: r.Delivery!.external_delivery_id! }));
    }
}
