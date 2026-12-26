import { prismaClient } from '../../../../infra/databases/prisma.config';
import { EcommerceOrderStatus } from '@prisma/client';
import { refundOrder, CancelReason, OrderStatusChangedError, SettlementResult } from '../services/order-settlement';
import { IEcommerceOrderRepository, OrderForActions } from './ecommerce-order.repository';

export class EcommerceOrderPrismaRepository implements IEcommerceOrderRepository {
    async findOrder(uuid: string): Promise<OrderForActions | null> {
        return prismaClient.ecommerceOrder.findUnique({
            where: { uuid },
            select: {
                uuid: true, business_info_uuid: true, user_info_uuid: true, status: true, confirmation_deadline: true,
                preparation_deadline: true, courier_called_at: true,
                DestinationAddress: { select: { line1: true, line2: true, neighborhood: true, city: true, state: true, latitude: true, longitude: true } },
            },
        }).then((o) => (o ? { ...o, destination: o.DestinationAddress, DestinationAddress: undefined } : null));
    }

    async claimConfirmation(uuid: string, now: Date, preparationDeadline: Date): Promise<boolean> {
        const r = await prismaClient.ecommerceOrder.updateMany({
            where: { uuid, status: 'AWAITING_STORE_CONFIRMATION', confirmation_deadline: { gt: now } },
            data: { status: 'PREPARING', confirmed_at: now, preparation_deadline: preparationDeadline },
        });
        return r.count === 1;
    }

    async claimCourierCall(uuid: string, now: Date): Promise<boolean> {
        const r = await prismaClient.ecommerceOrder.updateMany({
            where: { uuid, status: 'PREPARING', courier_called_at: null, preparation_deadline: { gt: now } },
            data: { courier_called_at: now },
        });
        return r.count === 1;
    }

    async revertCourierCall(uuid: string): Promise<void> {
        await prismaClient.ecommerceOrder.updateMany({
            where: { uuid, status: 'PREPARING', Delivery: { external_delivery_id: null } },
            data: { courier_called_at: null },
        });
    }

    async refundBeforeCourier(uuid: string, reason: CancelReason): Promise<SettlementResult> {
        try {
            return await prismaClient.$transaction((tx) => refundOrder(tx, uuid, reason, ['PREPARING'], { courier_called_at: null }), { timeout: 20000 });
        } catch (err) {
            if (err instanceof OrderStatusChangedError) return 'NOT_ALLOWED';
            throw err;
        }
    }

    async findExpiredPreparation(now: Date): Promise<string[]> {
        const rows = await prismaClient.ecommerceOrder.findMany({
            where: { status: 'PREPARING', courier_called_at: null, preparation_deadline: { lt: now } },
            select: { uuid: true },
            take: 200,
        });
        return rows.map((r) => r.uuid);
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

    private async list(where: any, filter: { page: number; limit: number }) {
        const [rows, total] = await Promise.all([
            prismaClient.ecommerceOrder.findMany({
                where, orderBy: { created_at: 'desc' }, skip: (filter.page - 1) * filter.limit, take: filter.limit,
                select: {
                    uuid: true, status: true, created_at: true, confirmation_deadline: true, preparation_deadline: true, courier_called_at: true, cancel_reason: true,
                    total_items_amount: true, freight_amount: true,
                    User: { select: { full_name: true, phone: true } },
                    Business: { select: { fantasy_name: true, corporate_reason: true } },
                    Items: { select: { quantity: true, unit_price: true, Product: { select: { name: true } } } },
                    Delivery: { select: { status: true } },
                    DestinationAddress: { select: { line1: true, line2: true, neighborhood: true, city: true, state: true } },
                },
            }),
            prismaClient.ecommerceOrder.count({ where }),
        ]);
        return {
            total,
            data: rows.map((o) => ({
                uuid: o.uuid, status: o.status, created_at: o.created_at, confirmation_deadline: o.confirmation_deadline,
                preparation_deadline: o.preparation_deadline, courier_called_at: o.courier_called_at, cancel_reason: o.cancel_reason,
                store_name: o.Business.fantasy_name || o.Business.corporate_reason,
                customer_name: o.User.full_name, customer_phone: o.User.phone,
                items: o.Items.map((i) => ({ name: i.Product.name, quantity: i.quantity, unit_price: i.unit_price })),
                items_total_cents: o.total_items_amount, freight_cents: o.freight_amount,
                delivery_status: o.Delivery?.status ?? null, destination: o.DestinationAddress,
            })),
        };
    }

    listByBusiness(businessInfoUuid: string, filter: any) {
        return this.list({ business_info_uuid: businessInfoUuid, ...(filter.statuses?.length ? { status: { in: filter.statuses } } : {}) }, filter);
    }

    listByUser(userInfoUuid: string, filter: any) {
        return this.list({ user_info_uuid: userInfoUuid, ...(filter.statuses?.length ? { status: { in: filter.statuses } } : {}) }, filter);
    }

    async findNotificationData(uuid: string) {
        const o = await prismaClient.ecommerceOrder.findUnique({
            where: { uuid },
            select: {
                uuid: true, total_items_amount: true, freight_amount: true, confirmation_deadline: true,
                User: { select: { full_name: true } },
                Business: { select: { uuid: true, fantasy_name: true, corporate_reason: true, email: true, phone_1: true } },
                Items: { select: { quantity: true, unit_price: true, Product: { select: { name: true } } } },
            },
        });
        if (!o) return null;
        return {
            order_uuid: o.uuid,
            business: { uuid: o.Business.uuid, name: o.Business.fantasy_name || o.Business.corporate_reason, email: o.Business.email, phone: o.Business.phone_1 },
            customer_name: o.User.full_name,
            items: o.Items.map((i) => ({ name: i.Product.name, quantity: i.quantity, unit_price: i.unit_price })),
            items_total_cents: o.total_items_amount,
            freight_cents: o.freight_amount,
            confirmation_deadline: o.confirmation_deadline,
        };
    }

    async claimConfirmationReminders(now: Date, withinMinutes: number): Promise<string[]> {
        const candidates = await prismaClient.ecommerceOrder.findMany({
            where: {
                status: 'AWAITING_STORE_CONFIRMATION', confirmation_reminder_sent_at: null,
                confirmation_deadline: { gt: now, lte: new Date(now.getTime() + withinMinutes * 60 * 1000) },
            },
            select: { uuid: true }, take: 200,
        });
        const claimed: string[] = [];
        for (const c of candidates) {
            const r = await prismaClient.ecommerceOrder.updateMany({ where: { uuid: c.uuid, confirmation_reminder_sent_at: null }, data: { confirmation_reminder_sent_at: now } });
            if (r.count === 1) claimed.push(c.uuid);
        }
        return claimed;
    }

    async claimStuckWithoutDeliveryId(calledBefore: Date) {
        const candidates = await prismaClient.ecommerceOrder.findMany({
            where: { status: 'PREPARING', stuck_alert_sent_at: null, courier_called_at: { lt: calledBefore }, Delivery: { external_delivery_id: null } },
            select: { uuid: true, courier_called_at: true }, take: 200,
        });
        const claimed: { uuid: string; courier_called_at: Date | null }[] = [];
        for (const c of candidates) {
            const r = await prismaClient.ecommerceOrder.updateMany({ where: { uuid: c.uuid, stuck_alert_sent_at: null }, data: { stuck_alert_sent_at: new Date() } });
            if (r.count === 1) claimed.push(c);
        }
        return claimed;
    }

    async findExpiredAwaitingConfirmation(now: Date): Promise<string[]> {
        const rows = await prismaClient.ecommerceOrder.findMany({
            where: { status: 'AWAITING_STORE_CONFIRMATION', confirmation_deadline: { lt: now } },
            select: { uuid: true },
            take: 200,
        });
        return rows.map((r) => r.uuid);
    }

    async findDispatchedWithoutDriver(calledBefore: Date) {
        const rows = await prismaClient.ecommerceOrder.findMany({
            where: {
                status: 'PREPARING',
                courier_called_at: { lt: calledBefore },
                Delivery: { external_delivery_id: { not: null }, status: { in: ['PENDING', 'DISTRIBUTING', 'WAITING_ACCEPTANCE'] } },
            },
            select: { uuid: true, Delivery: { select: { external_delivery_id: true } } },
            take: 200,
        });
        return rows.map((r) => ({ uuid: r.uuid, external_delivery_id: r.Delivery!.external_delivery_id! }));
    }
}
