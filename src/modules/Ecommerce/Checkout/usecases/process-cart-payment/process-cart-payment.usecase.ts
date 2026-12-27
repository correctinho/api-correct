import { canUserItemSpend } from '../../../../../infra/databases/money-guards';
import { pinAttemptGuard, remainingAttemptsText } from "../../../../../infra/security/pin-attempt-guard";
import { freightQuoteTtlMinutes } from "../../../Carts/services/freight-quote-ttl";
import { TransactionStatus } from "@prisma/client";
import { Uuid } from "../../../../../@shared/ValueObjects/uuid.vo";
import { CustomError } from "../../../../../errors/custom.error";
import { IAppUserItemRepository } from "../../../../AppUser/AppUserManagement/repositories/app-user-item-repository";
import { IPartnerConfigRepository } from "../../../../Company/PartnerConfig/repositories/partner-config.repository";
import { ICartRepository } from "../../../Carts/repositories/cart.repository";
import { IDeliveryProvider } from "../../../Deliveries/IDeliveryProvider";
import { IEcommerceCheckoutRepository } from "../../repositories/ecommerce-checkout.repository";
import { InputProcessCartPaymentDTO, OutputProcessCartPaymentDTO } from "./process-cart-payment.dto";
import { TransactionEntity } from "../../../../Payments/Transactions/entities/transaction-order.entity";
import { ICompanyAddressRepository } from "../../../../Company/CompanyAddress/repositories/company-address.repository";
import { IAppUserInfoRepository } from "../../../../AppUser/AppUserManagement/repositories/app-user-info.repository";
import { IPasswordCrypto } from "../../../../../infra/shared/crypto/password.crypto";

export class ProcessCartPaymentUseCase {
  constructor(
    private cartRepository: ICartRepository,
    private userItemRepository: IAppUserItemRepository,
    private partnerConfigRepository: IPartnerConfigRepository,
    private ecommerceCheckoutRepository: IEcommerceCheckoutRepository,
    private deliveryProvider: IDeliveryProvider,
    private companyAddressRepository: ICompanyAddressRepository, // INJEÇÃO RESTAURADA: Mantendo os domínios separados!
    private userInfoRepository: IAppUserInfoRepository,
    private pinHasher: IPasswordCrypto,
    private orderNotifier?: { notifyNewOrder(orderUuid: string): Promise<void> },
  ) { }

  async execute(data: InputProcessCartPaymentDTO): Promise<OutputProcessCartPaymentDTO> {
    const { cart_uuid, payment_method_uuid, appUserInfoID } = data;

    // 0. PIN de transação: confirma que quem paga é o dono da conta (mesma regra dos outros pagamentos do app)
    if (!data.existing_pin) {
      throw new CustomError("Você ainda não criou o seu PIN de transação.", 403);
    }
    if (!data.incoming_pin) {
      throw new CustomError("Informe o seu PIN de transação.", 400);
    }
    await pinAttemptGuard.verify(
      'transaction', appUserInfoID, String(data.incoming_pin), data.existing_pin, this.pinHasher,
      (remaining) => new CustomError("PIN de transação inválido." + remainingAttemptsText(remaining), 403)
    );

    // 1. Busca e valida o Carrinho
    const cart = await this.cartRepository.findCartById(new Uuid(cart_uuid));
    if (!cart) {
      throw new CustomError("Carrinho não encontrado.", 404);
    }
    if (cart.user_info_uuid.uuid !== appUserInfoID) {
      throw new CustomError("Este carrinho não pertence a este usuário.", 403);
    }
    if (cart.items.length === 0) {
      throw new CustomError("O carrinho está vazio.", 400);
    }

    const businessInfoUuid = cart.business_info_uuid.uuid;

    // 2. Busca e valida o Meio de Pagamento (UserItem)
    const userItem = await this.userItemRepository.find(new Uuid(payment_method_uuid));
    if (!userItem) {
      throw new CustomError("Meio de pagamento não encontrado.", 404);
    }
    if (userItem.user_info_uuid.uuid !== appUserInfoID) {
      throw new CustomError("O meio de pagamento não pertence a este usuário.", 403);
    }
    if (!canUserItemSpend(userItem.status)) {
      throw new CustomError("O meio de pagamento selecionado está inativo ou bloqueado.", 403);
    }

    // 3. Valida se o benefício é aceito pelo parceiro
    const partnerConfig = await this.partnerConfigRepository.findByPartnerId(businessInfoUuid);
    if (!partnerConfig) {
      throw new CustomError("Configuração do parceiro não encontrada.", 404);
    }

    const isBenefitValid = partnerConfig.items_uuid.some((item) => item === userItem.item_uuid.uuid);
    if (!isBenefitValid) {
      throw new CustomError("Este meio de pagamento não é aceito por esta loja.", 403);
    }

    // 4. Calcula o valor total a ser pago
    const productsTotal = cart.calculateTotalInCents();

    const freightAmount = cart.freight_amount || 0;
    const totalAmount = productsTotal + freightAmount;

    // Chave geral das entregas: desligada, nenhuma compra com frete é aceita (nada é debitado).
    if (freightAmount > 0 && process.env.DELIVERY_ENABLED !== 'true') {
      throw new CustomError("Entrega indisponível no momento.", 503);
    }

    // A cotação do frete vale por FREIGHT_QUOTE_TTL_MINUTES (padrão 15, o mesmo prazo informado ao app na cotação)
    if (freightAmount > 0) {
      if (!cart.freight_quoted_at) {
        throw new CustomError("Cotação de frete inválida. Calcule o frete novamente.", 409);
      }
      const ttlMinutes = freightQuoteTtlMinutes();
      const ageMinutes = (Date.now() - new Date(cart.freight_quoted_at).getTime()) / 60000;
      if (ageMinutes > ttlMinutes) {
        throw new CustomError("Cotação de frete expirada. Calcule o frete novamente.", 409);
      }
    }

    // A entidade devolve o saldo em reais; o total do carrinho está em centavos.
    const userBalanceInCents = Math.round(userItem.balance * 100);
    if (userBalanceInCents < totalAmount) {
      throw new CustomError("Saldo insuficiente para realizar esta compra.", 403);
    }

    // =========================================================================
    // 4.5 VALIDAÇÃO ANTECIPADA DE LOGÍSTICA (FAIL-FAST)
    // Garantimos que a origem e destino existem ANTES de debitar o dinheiro
    // =========================================================================
    let originAddr = null;
    let userInfo = null;

    if (freightAmount > 0) {
      // A. Valida a Origem (Loja): Usa o Repositório dedicado para não misturar domínios!
      const dispatchUuid = partnerConfig.dispatch_address_uuid;
      if (!dispatchUuid) {
        throw new CustomError("A loja não configurou o endereço de despacho. Entrega indisponível.", 400);
      }

      originAddr = await this.companyAddressRepository.findById(dispatchUuid);
      if (!originAddr || !originAddr.line1 || !originAddr.neighborhood || !originAddr.city || !originAddr.state) {
        throw new CustomError("O endereço de despacho da loja está incompleto (faltam rua, bairro, cidade ou UF).", 400);
      }

      // B. Valida o Endereço de Destino (Vem do Carrinho, Tipado!)
      const destAddress = cart.destination_address;
      if (!destAddress) {
        throw new CustomError("Endereço de entrega não encontrado no carrinho. Por favor, calcule o frete novamente.", 400);
      }

      // C. Valida o Cliente (Para pegarmos Nome e Telefone para o Motoboy)
      userInfo = await this.userInfoRepository.find(new Uuid(appUserInfoID));
      if (!userInfo || !userInfo.full_name || !userInfo.phone) {
        throw new CustomError("Os dados do seu perfil (Nome ou Telefone) estão incompletos para realizarmos a entrega.", 400);
      }
    }

    // 5. Instancia a TransactionEntity com os valores totais
    // O total do carrinho está em centavos, por isso createFromCents (o create espera reais).
    const transactionEntity = TransactionEntity.createFromCents({
      original_price: totalAmount,
      discount_percentage: 0,
      net_price: totalAmount,
      user_item_uuid: userItem.uuid,
      favored_business_info_uuid: new Uuid(businessInfoUuid),
      transaction_type: 'ECOMMERCE_PAYMENT',
      description: "Compra via Ecommerce - Carrinho"
    });

    // 6. Injeta as Taxas e o Cashback Configuradas na Loja
    // A entidade de transação trabalha com percentuais escalados (x10000, ex.: 2,5% = 25000);
    // os getters sem "_raw" do PartnerConfig já vêm divididos, então voltamos à escala original.
    const toScaled = (percentage?: number) => Math.round((percentage || 0) * 10000);
    transactionEntity.setPartnerCashbackPercentage(toScaled(partnerConfig.cashback_tax));

    const totalFeePercentage = partnerConfig.admin_tax_raw + partnerConfig.marketing_tax_raw + toScaled(partnerConfig.market_place_tax);
    transactionEntity.calculateFeePercentage(totalFeePercentage, 0);

    // 7. A MÁGICA SEGURA: Calcula as taxas excluindo o frete
    transactionEntity.calculateEcommerceFee(freightAmount);
    transactionEntity.changeStatus(TransactionStatus.success);

    const isPrePaid = userItem.item_category === "pre_pago";

    // 8. Salva a transação, pedido e delivery no banco (Atomic)
    const result = await this.ecommerceCheckoutRepository.processCheckout({
      transactionEntity,
      cartEntity: cart,
      user_info_uuid: new Uuid(appUserInfoID),
      user_item_uuid: userItem.uuid,
      freight_amount: freightAmount,
      employer_cutoff_day: undefined,
      isPrePaid
    });

    // 8.1 Avisa a loja que há um pedido esperando confirmação (não bloqueia nem derruba o checkout)
    if (result.order_status === 'AWAITING_STORE_CONFIRMATION' && this.orderNotifier) {
      await this.orderNotifier.notifyNewOrder(result.ecommerce_order_uuid);
    }

    // 9. A corrida na Machine NÃO é aberta aqui: só depois que a loja confirma o pedido
    // (Orders/usecases/confirm-order). Até lá o dinheiro fica em custódia.

    return {
      ecommerce_order_uuid: result.ecommerce_order_uuid,
      transaction_uuid: transactionEntity.uuid.uuid,
      delivery_status: result.delivery_status,
      order_status: result.order_status,
      confirmation_deadline: result.confirmation_deadline
    };
  }
}