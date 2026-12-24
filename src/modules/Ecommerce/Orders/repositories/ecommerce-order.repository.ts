import { CancelReason, SettlementResult } from '../services/order-settlement';

export interface OrderForActions {
    uuid: string;
    business_info_uuid: string;
    user_info_uuid: string;
    status: string;
    confirmation_deadline: Date | null;
    destination: {
        line1: string | null; line2: string | null; neighborhood: string | null; city: string | null; state: string | null;
        latitude: number | null; longitude: number | null;
    } | null;
}

export interface OrderNotificationData {
    order_uuid: string;
    business: { uuid: string; name: string | null; email: string; phone: string };
    customer_name: string;
    items: { name: string; quantity: number; unit_price: number }[];
    items_total_cents: number;
    freight_cents: number;
    confirmation_deadline: Date | null;
}

export interface OrderListItem {
    uuid: string;
    status: string;
    created_at: Date;
    confirmation_deadline: Date | null;
    cancel_reason: string | null;
    store_name: string | null;
    customer_name: string;
    customer_phone: string | null;
    items: { name: string; quantity: number; unit_price: number }[];
    items_total_cents: number;
    freight_cents: number;
    delivery_status: string | null;
    destination: { line1: string | null; line2: string | null; neighborhood: string | null; city: string | null; state: string | null } | null;
}

export interface OrderListFilter { statuses?: string[]; page: number; limit: number }
export interface OrderListResult { data: OrderListItem[]; total: number }

export interface IEcommerceOrderRepository {
    listByBusiness(businessInfoUuid: string, filter: OrderListFilter): Promise<OrderListResult>;
    listByUser(userInfoUuid: string, filter: OrderListFilter): Promise<OrderListResult>;
    findNotificationData(uuid: string): Promise<OrderNotificationData | null>;
    /** Marca (uma única vez) os pedidos aguardando cujo prazo termina em até `withinMinutes`. Devolve os pedidos marcados. */
    claimConfirmationReminders(now: Date, withinMinutes: number): Promise<string[]>;
    /** Marca (uma única vez) os pedidos confirmados antes de `confirmedBefore` que continuam sem id de corrida. */
    claimStuckWithoutDeliveryId(confirmedBefore: Date): Promise<{ uuid: string; confirmed_at: Date | null }[]>;
    findOrder(uuid: string): Promise<OrderForActions | null>;
    /** Passa AWAITING_STORE_CONFIRMATION -> PREPARING só se o prazo não venceu. Retorna false se outra chamada chegou antes. */
    claimConfirmation(uuid: string, now: Date): Promise<boolean>;
    /** Volta o pedido a AWAITING_STORE_CONFIRMATION (a abertura da corrida falhou). */
    revertConfirmation(uuid: string): Promise<void>;
    setDeliveryExternalId(uuid: string, externalDeliveryId: string): Promise<void>;
    /** Estorna tudo. Com onlyIfStatusIn, só estorna se o pedido ainda estiver em um desses status (senão devolve NOT_ALLOWED). */
    refund(uuid: string, reason: CancelReason, onlyIfStatusIn?: string[]): Promise<SettlementResult>;
    findExpiredAwaitingConfirmation(now: Date): Promise<string[]>;
    /** Pedidos confirmados há mais de `confirmedBefore` cuja corrida ninguém aceitou. */
    findDispatchedWithoutDriver(confirmedBefore: Date): Promise<{ uuid: string; external_delivery_id: string }[]>;
}
