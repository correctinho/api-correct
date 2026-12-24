import { Uuid } from '../../../../@shared/ValueObjects/uuid.vo';
import { CustomError } from '../../../../errors/custom.error';
import { IAppUserInfoRepository } from '../../../AppUser/AppUserManagement/repositories/app-user-info.repository';
import { ICompanyAddressRepository } from '../../../Company/CompanyAddress/repositories/company-address.repository';
import { IPartnerConfigRepository } from '../../../Company/PartnerConfig/repositories/partner-config.repository';
import { ICartRepository } from '../../Carts/repositories/cart.repository';
import { IDeliveryProvider } from '../../Deliveries/IDeliveryProvider';
import { IEcommerceOrderRepository } from '../repositories/ecommerce-order.repository';

/** A loja confirma o pedido: só agora a corrida é aberta na Machine. */
export class ConfirmOrderUseCase {
    constructor(
        private orderRepository: IEcommerceOrderRepository,
        private cartRepository: ICartRepository,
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
        if (order.status !== 'AWAITING_STORE_CONFIRMATION') {
            throw new CustomError('Este pedido não está aguardando confirmação.', 409);
        }

        const now = new Date();
        if (!order.confirmation_deadline || order.confirmation_deadline <= now) {
            await this.orderRepository.refund(order.uuid, 'STORE_TIMEOUT', ['AWAITING_STORE_CONFIRMATION']);
            throw new CustomError('O prazo para confirmar o pedido terminou. O pedido foi cancelado e o valor devolvido ao cliente.', 409);
        }

        // Reserva a confirmação antes de chamar a Machine: duas confirmações simultâneas não abrem duas corridas.
        if (!(await this.orderRepository.claimConfirmation(order.uuid, now))) {
            throw new CustomError('Este pedido não está mais aguardando confirmação.', 409);
        }

        let externalDeliveryId: string;
        try {
            const partnerConfig = await this.partnerConfigRepository.findByPartnerId(order.business_info_uuid);
            const origin = partnerConfig?.dispatch_address_uuid ? await this.companyAddressRepository.findById(partnerConfig.dispatch_address_uuid) : null;
            const cart = await this.cartRepository.findCartById(new Uuid(order.uuid));
            const user = await this.userInfoRepository.find(new Uuid(order.user_info_uuid));
            const dest = cart?.destination_address;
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
            console.error('Falha ao abrir a corrida na Machine; pedido volta a aguardar confirmação.', { order_uuid: order.uuid, error: err?.message });
            await this.orderRepository.revertConfirmation(order.uuid);
            throw new CustomError('Não foi possível chamar o entregador agora. Tente confirmar novamente em instantes.', 502);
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
