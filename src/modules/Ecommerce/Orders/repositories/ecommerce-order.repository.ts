import { CancelReason, SettlementResult } from '../services/order-settlement';

export interface OrderForActions {
    uuid: string;
    business_info_uuid: string;
    user_info_uuid: string;
    status: string;
    confirmation_deadline: Date | null;
    preparation_deadline: Date | null;
    courier_called_at: Date | null;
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
    preparation_deadline: Date | null;
    courier_called_at: Date | null;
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
    /** Marca (uma única vez) os pedidos cujo entregador foi chamado antes de `calledBefore` e que continuam sem id de corrida. */
    claimStuckWithoutDeliveryId(calledBefore: Date): Promise<{ uuid: string; courier_called_at: Date | null }[]>;
    findOrder(uuid: string): Promise<OrderForActions | null>;
    /** Passa AWAITING_STORE_CONFIRMATION -> PREPARING (a loja aceitou) só se o prazo não venceu, e define o prazo do preparo. Retorna false se outra chamada chegou antes. */
    claimConfirmation(uuid: string, now: Date, preparationDeadline: Date): Promise<boolean>;
    /** Reserva a chamada do entregador (uma só): pedido em PREPARING, entregador ainda não chamado e prazo do preparo não vencido. */
    claimCourierCall(uuid: string, now: Date): Promise<boolean>;
    /** Desfaz a reserva quando a Machine não abriu a corrida (só se ainda não há id de corrida). */
    revertCourierCall(uuid: string): Promise<void>;
    /** Recusa durante o preparo: estorna só se o entregador ainda não foi chamado. */
    refundBeforeCourier(uuid: string, reason: CancelReason): Promise<SettlementResult>;
    /** Pedidos aceitos cujo prazo para chamar o entregador terminou. */
    findExpiredPreparation(now: Date): Promise<string[]>;
    setDeliveryExternalId(uuid: string, externalDeliveryId: string): Promise<void>;
    /** Estorna tudo. Com onlyIfStatusIn, só estorna se o pedido ainda estiver em um desses status (senão devolve NOT_ALLOWED). */
    refund(uuid: string, reason: CancelReason, onlyIfStatusIn?: string[]): Promise<SettlementResult>;
    findExpiredAwaitingConfirmation(now: Date): Promise<string[]>;
    /** Pedidos cujo entregador foi chamado antes de `calledBefore` e cuja corrida ninguém aceitou. */
    findDispatchedWithoutDriver(calledBefore: Date): Promise<{ uuid: string; external_delivery_id: string }[]>;
}
