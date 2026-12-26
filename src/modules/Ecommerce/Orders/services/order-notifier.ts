import { IMailProvider } from '../../../../infra/providers/MailProvider/models/IMailProvider';
import { IEcommerceOrderRepository, OrderNotificationData } from '../repositories/ecommerce-order.repository';

const brl = (cents: number) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const esc = (t: string | null | undefined) =>
    String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const timeBR = (d: Date) => d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });

/**
 * Avisos por e-mail dos pedidos com entrega.
 *  - Pedido novo: a loja tem até o prazo para confirmar.
 *  - Lembrete: o prazo está acabando e a loja ainda não respondeu.
 *  - Alerta interno (equipe): pedido confirmado que continua sem id de corrida.
 * Nunca derruba quem chamou: erro de envio só vai para o log. O e-mail não leva endereço nem telefone do cliente.
 */
export class OrderNotifier {
    constructor(private orderRepository: IEcommerceOrderRepository, private mailProvider: IMailProvider) {}

    private from() {
        return { name: 'Correct', address: process.env.MAIL_ACCOUNT_NOREPLY_USER || 'nao-responda@correct.com.br' };
    }

    private portalLink(): string {
        const base = (process.env.PARTNER_FRONTEND_URL || '').replace(/\/$/, '');
        return base ? `${base}/pedidos` : '';
    }

    private summary(d: OrderNotificationData): string {
        const rows = d.items.map((i) => `<li>${i.quantity}x ${esc(i.name)} - ${brl(i.unit_price * i.quantity)}</li>`).join('');
        return `<ul>${rows}</ul>
<p>Produtos: ${brl(d.items_total_cents)}<br>Frete: ${brl(d.freight_cents)}<br><b>Total: ${brl(d.items_total_cents + d.freight_cents)}</b></p>`;
    }

    private body(d: OrderNotificationData, intro: string): string {
        const link = this.portalLink();
        const deadline = d.confirmation_deadline ? `<p><b>Confirme até as ${timeBR(d.confirmation_deadline)}.</b> Passado o prazo, o pedido é cancelado e o cliente é reembolsado.</p>` : '';
        return `<p>Olá, ${esc(d.business.name)}!</p><p>${intro}</p><p>Cliente: ${esc(d.customer_name)}</p>${this.summary(d)}${deadline}${
            link ? `<p><a href="${esc(link)}">Abrir os pedidos no portal</a></p>` : '<p>Acesse o portal do parceiro, na tela Pedidos, para confirmar ou recusar.</p>'}
<p>O endereço de entrega aparece no portal depois que você confirma.</p>`;
    }

    private async sendToStore(orderUuid: string, subject: (d: OrderNotificationData) => string, intro: string): Promise<void> {
        try {
            const d = await this.orderRepository.findNotificationData(orderUuid);
            if (!d || !d.business.email) return;
            await this.mailProvider.sendMail({ to: d.business.email, subject: subject(d), body: this.body(d, intro), from: this.from() });
        } catch (err: any) {
            console.error(`[OrderNotifier] Falha ao enviar e-mail do pedido ${orderUuid}:`, err?.message);
        }
    }

    notifyNewOrder(orderUuid: string): Promise<void> {
        return this.sendToStore(orderUuid, (d) => `Novo pedido com entrega - ${brl(d.items_total_cents + d.freight_cents)}`, 'Você recebeu um novo pedido com entrega e ele aguarda a sua confirmação.');
    }

    notifyReminder(orderUuid: string, minutesRemaining: number): Promise<void> {
        return this.sendToStore(orderUuid, () => 'Lembrete: pedido aguardando confirmação', `Faltam cerca de ${minutesRemaining} minutos para o prazo do pedido abaixo acabar.`);
    }

    async notifyStuckWithoutDeliveryId(orderUuid: string, courierCalledAt: Date | null): Promise<void> {
        const to = process.env.DELIVERY_ALERT_EMAIL || process.env.MAIL_ACCOUNT_TI_USER;
        if (!to) {
            console.error(`[OrderNotifier] ALERTA sem destinatário (defina DELIVERY_ALERT_EMAIL): pedido ${orderUuid} sem id de corrida.`);
            return;
        }
        try {
            await this.mailProvider.sendMail({
                to, from: this.from(),
                subject: `[ALERTA] Pedido ${orderUuid} com entregador chamado e sem id de corrida`,
                body: `<p>O pedido <b>${esc(orderUuid)}</b> teve o entregador chamado${courierCalledAt ? ` em ${courierCalledAt.toISOString()}` : ''} e continua sem o id da corrida.</p>
<p>Conferir na Machine e gravar o id em <code>deliveries.external_delivery_id</code>, ou estornar o pedido.</p>`,
            });
        } catch (err: any) {
            console.error(`[OrderNotifier] Falha ao enviar alerta do pedido ${orderUuid}:`, err?.message);
        }
    }
}
