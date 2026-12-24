import { CancelReason, SettlementResult } from '../services/order-settlement';

export interface OrderForActions {
    uuid: string;
    business_info_uuid: string;
    user_info_uuid: string;
    status: string;
    confirmation_deadline: Date | null;
}

export interface IEcommerceOrderRepository {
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
