import { CustomError } from '../../../../errors/custom.error';
import { IEcommerceOrderRepository, OrderListItem } from '../repositories/ecommerce-order.repository';

const VALID_STATUSES = ['AWAITING_STORE_CONFIRMATION', 'PREPARING', 'IN_TRANSIT', 'DELIVERED', 'CANCELED', 'PAID', 'PENDING_PAYMENT'];

export interface ListOrdersInput { ownerUuid: string; status?: string; page?: number; limit?: number }

function normalize(input: ListOrdersInput) {
    const statuses = input.status ? input.status.split(',').map((s) => s.trim()).filter(Boolean) : [];
    const invalid = statuses.filter((s) => !VALID_STATUSES.includes(s));
    if (invalid.length) throw new CustomError(`Status inválido: ${invalid.join(', ')}`, 400);
    const page = Math.max(1, Math.floor(Number(input.page)) || 1);
    const limit = Math.min(50, Math.max(1, Math.floor(Number(input.limit)) || 20));
    return { statuses, page, limit };
}

const secondsRemaining = (o: OrderListItem, now: Date) =>
    o.status === 'AWAITING_STORE_CONFIRMATION' && o.confirmation_deadline
        ? Math.max(0, Math.floor((o.confirmation_deadline.getTime() - now.getTime()) / 1000))
        : null;

const preparationSecondsRemaining = (o: OrderListItem, now: Date) =>
    o.status === 'PREPARING' && !o.courier_called_at && o.preparation_deadline
        ? Math.max(0, Math.floor((o.preparation_deadline.getTime() - now.getTime()) / 1000))
        : null;

const addressLine = (a: NonNullable<OrderListItem['destination']>) =>
    [[a.line1, a.line2].filter(Boolean).join(', '), a.neighborhood, [a.city, a.state].filter(Boolean).join('/')].filter(Boolean).join(' - ');

/** Lista de pedidos da LOJA. Antes de confirmar, a loja não vê o endereço completo nem o telefone do cliente. */
export class ListBusinessOrdersUseCase {
    constructor(private orderRepository: IEcommerceOrderRepository) {}

    async execute(input: ListOrdersInput) {
        const f = normalize(input);
        const now = new Date();
        const { data, total } = await this.orderRepository.listByBusiness(input.ownerUuid, f);
        return {
            data: data.map((o) => {
                const confirmed = o.status !== 'AWAITING_STORE_CONFIRMATION';
                return {
                    uuid: o.uuid, status: o.status, created_at: o.created_at,
                    confirmation_deadline: o.confirmation_deadline, seconds_remaining: secondsRemaining(o, now),
                    cancel_reason: o.cancel_reason,
                    preparation_deadline: o.preparation_deadline, preparation_seconds_remaining: preparationSecondsRemaining(o, now),
                    courier_called: !!o.courier_called_at,
                    customer_name: o.customer_name,
                    customer_phone: confirmed ? o.customer_phone : null,
                    items: o.items, items_total_cents: o.items_total_cents, freight_cents: o.freight_cents,
                    total_cents: o.items_total_cents + o.freight_cents,
                    delivery_status: o.delivery_status,
                    destination: o.destination
                        ? { neighborhood: o.destination.neighborhood, city: o.destination.city, address: confirmed ? addressLine(o.destination) : null }
                        : null,
                };
            }),
            meta: { total_records: total, current_page: f.page, limit: f.limit, total_pages: Math.ceil(total / f.limit) },
        };
    }
}

/** Lista de pedidos do CLIENTE, para acompanhar no app. */
export class ListUserOrdersUseCase {
    constructor(private orderRepository: IEcommerceOrderRepository) {}

    async execute(input: ListOrdersInput) {
        const f = normalize(input);
        const now = new Date();
        const { data, total } = await this.orderRepository.listByUser(input.ownerUuid, f);
        return {
            data: data.map((o) => ({
                uuid: o.uuid, status: o.status, store_name: o.store_name, created_at: o.created_at,
                confirmation_deadline: o.confirmation_deadline, seconds_remaining: secondsRemaining(o, now),
                cancel_reason: o.cancel_reason,
                preparation_deadline: o.preparation_deadline, preparation_seconds_remaining: preparationSecondsRemaining(o, now),
                courier_called: !!o.courier_called_at,
                items: o.items, items_total_cents: o.items_total_cents, freight_cents: o.freight_cents,
                total_cents: o.items_total_cents + o.freight_cents,
                delivery_status: o.delivery_status,
            })),
            meta: { total_records: total, current_page: f.page, limit: f.limit, total_pages: Math.ceil(total / f.limit) },
        };
    }
}
