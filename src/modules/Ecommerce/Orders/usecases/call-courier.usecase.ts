import { Uuid } from '../../../../@shared/ValueObjects/uuid.vo';
import { CustomError } from '../../../../errors/custom.error';
import { IAppUserInfoRepository } from '../../../AppUser/AppUserManagement/repositories/app-user-info.repository';
import { ICompanyAddressRepository } from '../../../Company/CompanyAddress/repositories/company-address.repository';
import { IPartnerConfigRepository } from '../../../Company/PartnerConfig/repositories/partner-config.repository';
import { IDeliveryProvider } from '../../Deliveries/IDeliveryProvider';
import { IEcommerceOrderRepository } from '../repositories/ecommerce-order.repository';

/** A loja chama o entregador (pedido pronto ou quase): só agora a corrida é aberta na Machine. */
export class CallCourierUseCase {
    constructor(
        private orderRepository: IEcommerceOrderRepository,
        private partnerConfigRepository: IPartnerConfigRepository,
        private companyAddressRepository: ICompanyAddressRepository,
        private userInfoRepository: IAppUserInfoRepository,
        private deliveryProvider: IDeliveryProvider,
    ) {}

    async execute(input: { orderUuid: string; businessInfoUuid: string }): Promise<{ order_uuid: string; status: string; external_delivery_id: string }> {
        const order = await this.orderRepository.findOrder(input.orderUuid);
        if (!order || order.business_info_uuid !== input.businessInfoUuid) {
            throw new CustomError('Pedido não encontrado.', 404);
        }
        if (order.status !== 'PREPARING') {
            throw new CustomError('Só é possível chamar o entregador de um pedido em preparo.', 409);
        }
        if (order.courier_called_at) {
            throw new CustomError('O entregador já foi chamado para este pedido.', 409);
        }

        const now = new Date();
        if (!order.preparation_deadline || order.preparation_deadline <= now) {
            const refunded = await this.orderRepository.refund(order.uuid, 'PREPARATION_TIMEOUT', ['PREPARING']);
            if (refunded === 'DONE') {
                throw new CustomError('O prazo para chamar o entregador terminou. O pedido foi cancelado e o valor devolvido ao cliente.', 409);
            }
            throw new CustomError('O prazo para chamar o entregador terminou. O cancelamento será concluído em instantes.', 409);
        }

        // Reserva a chamada antes de falar com a Machine: dois cliques simultâneos não abrem duas corridas.
        if (!(await this.orderRepository.claimCourierCall(order.uuid, now))) {
            // A reserva também falha se o prazo venceu entre a leitura e agora: diz o motivo certo.
            const current = await this.orderRepository.findOrder(order.uuid);
            if (current && current.status === 'PREPARING' && !current.courier_called_at) {
                throw new CustomError('O prazo para chamar o entregador terminou. O cancelamento será concluído em instantes.', 409);
            }
            throw new CustomError('O entregador já foi chamado ou o pedido mudou de situação.', 409);
        }

        let externalDeliveryId: string;
        try {
            const partnerConfig = await this.partnerConfigRepository.findByPartnerId(order.business_info_uuid);
            const origin = partnerConfig?.dispatch_address_uuid ? await this.companyAddressRepository.findById(partnerConfig.dispatch_address_uuid) : null;
            const user = await this.userInfoRepository.find(new Uuid(order.user_info_uuid));
            const dest = order.destination;
            if (!origin || !dest || !user) throw new Error('Dados de origem, destino ou cliente incompletos.');

            const created = await this.deliveryProvider.createDelivery({
                transactionUuid: order.uuid,
                origin: {
                    address: `${origin.line1}, ${origin.line2 || 'S/N'}`,
                    neighborhood: origin.neighborhood,
                    city: origin.city,
                    state: origin.state,
                    lat: origin.latitude || 0,
                    lng: origin.longitude || 0,
                },
                destination: {
                    name: user.full_name,
                    phone: user.phone,
                    address: `${dest.line1}, ${dest.line2 || 'S/N'}`,
                    neighborhood: dest.neighborhood,
                    city: dest.city,
                    state: dest.state,
                    lat: dest.latitude || 0,
                    lng: dest.longitude || 0,
                },
            });
            externalDeliveryId = created.externalDeliveryId;
        } catch (err: any) {
            console.error('Falha ao abrir a corrida na Machine; a loja pode tentar de novo.', { order_uuid: order.uuid, error: err?.message });
            await this.orderRepository.revertCourierCall(order.uuid);
            throw new CustomError('Não foi possível chamar o entregador agora. Tente novamente em instantes.', 502);
        }

        // A corrida já existe na Machine: não reverter daqui em diante.
        await this.saveExternalId(order.uuid, externalDeliveryId);
        return { order_uuid: order.uuid, status: 'PREPARING', external_delivery_id: externalDeliveryId };
    }

    /** Sem o id o webhook não acha a entrega: tenta 3 vezes e, se falhar, deixa um alerta com os dados para ajuste manual. */
    private async saveExternalId(orderUuid: string, externalDeliveryId: string): Promise<void> {
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await this.orderRepository.setDeliveryExternalId(orderUuid, externalDeliveryId);
                return;
            } catch (err: any) {
                if (attempt === 3) {
                    console.error(`[ALERTA] Corrida ${externalDeliveryId} aberta na Machine, mas o id NÃO foi gravado no pedido ${orderUuid}. Gravar manualmente em deliveries.external_delivery_id.`, err?.message);
                    return;
                }
                await new Promise((resolve) => setTimeout(resolve, 200 * attempt));
            }
        }
    }
}
