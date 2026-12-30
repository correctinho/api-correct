import { ProcessCartPaymentUseCase } from "../process-cart-payment.usecase";
import { Uuid } from "../../../../../../@shared/ValueObjects/uuid.vo";

// O limite de tentativas usa o Redis; aqui ele é simulado (o comportamento real é testado em infra/security e no e2e pin-limit).
jest.mock('../../../../../../infra/security/pin-attempt-guard', () => {
    const actual = jest.requireActual('../../../../../../infra/security/pin-attempt-guard');
    const memory = new actual.PinAttemptGuard(() => ({ incr: async () => 1, expire: async () => undefined, del: async () => undefined }));
    return { ...actual, pinAttemptGuard: memory };
});

describe("ProcessCartPaymentUseCase", () => {
    let processCartPaymentUseCase: ProcessCartPaymentUseCase;
    let mockCartRepository: any;
    let mockUserItemRepository: any;
    let mockPartnerConfigRepository: any;
    let mockEcommerceCheckoutRepository: any;
    let mockDeliveryProvider: any;
    let mockCompanyAddressRepository: any;
    let mockUserInfoRepository: any;
    let mockPinHasher: any;

    beforeEach(() => {
        process.env.DELIVERY_ENABLED = 'true';
        mockCartRepository = {
            findCartById: jest.fn()
        };
        mockUserItemRepository = {
            find: jest.fn()
        };
        mockPartnerConfigRepository = {
            findByPartnerId: jest.fn()
        };
        mockEcommerceCheckoutRepository = {
            processCheckout: jest.fn(),
            setDeliveryExternalId: jest.fn()
        };
        mockDeliveryProvider = {
            createDelivery: jest.fn()
        };
        mockCompanyAddressRepository = {
            findById: jest.fn()
        };
        mockPinHasher = { hash: jest.fn(), compare: jest.fn().mockResolvedValue(true) };
        mockUserInfoRepository = {
            find: jest.fn()
        };

        processCartPaymentUseCase = new ProcessCartPaymentUseCase(
            mockCartRepository,
            mockUserItemRepository,
            mockPartnerConfigRepository,
            mockEcommerceCheckoutRepository,
            mockDeliveryProvider,
            mockCompanyAddressRepository,
            mockUserInfoRepository,
            mockPinHasher
        );
    });

    it("deve processar o pagamento do carrinho com sucesso", async () => {
        // Arrange
        const mockInput = {
            cart_uuid: new Uuid().uuid,
            payment_method_uuid: new Uuid().uuid,
            appUserInfoID: new Uuid().uuid,
            appUserUUID: new Uuid().uuid,
            incoming_pin: '1234',
            existing_pin: 'hash-do-pin'
        };

        const benefitUuid = new Uuid().uuid;

        // setup cart mock
        mockCartRepository.findCartById.mockResolvedValue({
            user_info_uuid: { uuid: mockInput.appUserInfoID },
            business_info_uuid: { uuid: new Uuid().uuid },
            items: [
                {
                    quantity: 1,
                    product: { price_in_cents: 1000 }
                }
            ],
            freight_amount: 500,
            freight_quoted_at: new Date(),
            calculateTotalInCents: () => 1000,
            destination_address: {
                line1: "Rua Teste",
                line2: "123",
                neighborhood: "Centro",
                city: "Campo Grande",
                state: "MS",
                latitude: -20,
                longitude: -54
            }
        });

        // setup user item mock
        mockUserItemRepository.find.mockResolvedValue({
            uuid: new Uuid(),
            user_info_uuid: { uuid: mockInput.appUserInfoID },
            status: "active",
            item_category: "pre_pago",
            balance: 20, // 20 reais (a entidade devolve reais), suficiente para cobrir frete + itens (1500 centavos)
            item_uuid: { uuid: benefitUuid }
        });

        // setup partner config mock
        mockPartnerConfigRepository.findByPartnerId.mockResolvedValue({
            items_uuid: [benefitUuid],
            dispatch_address_uuid: new Uuid().uuid,
            cashback_tax: 0,
            admin_tax: 0,
            admin_tax_raw: 0,
            marketing_tax_raw: 0,
            marketing_tax: 0,
            market_place_tax: 0
        });

        // setup address and user profile mock
        mockCompanyAddressRepository.findById.mockResolvedValue({
            line1: "Rua Loja",
            neighborhood: "Centro",
            city: "Campo Grande",
            state: "MS",
            latitude: -20.1,
            longitude: -54.1
        });

        mockUserInfoRepository.find.mockResolvedValue({
            full_name: "Cliente Teste",
            phone: "67999999999"
        });

        // checkout
        const orderUuid = new Uuid().uuid;
        mockEcommerceCheckoutRepository.processCheckout.mockResolvedValue({
            ecommerce_order_uuid: orderUuid,
            delivery_status: "CREATED",
            order_status: "AWAITING_STORE_CONFIRMATION",
            confirmation_deadline: "2026-12-24T12:10:00.000Z"
        });

        // Act
        const result = await processCartPaymentUseCase.execute(mockInput);

        // Assert
        expect(result).toBeDefined();
        expect(result.ecommerce_order_uuid).toBeDefined();
        expect(result.transaction_uuid).toBeDefined();
        expect(result.delivery_status).toBe("CREATED");

        // Verifica se todas as dependências foram chamadas corretamente
        expect(mockCartRepository.findCartById).toHaveBeenCalled();
        expect(mockUserItemRepository.find).toHaveBeenCalled();
        expect(mockPartnerConfigRepository.findByPartnerId).toHaveBeenCalled();
        expect(mockCompanyAddressRepository.findById).toHaveBeenCalled();
        expect(mockUserInfoRepository.find).toHaveBeenCalled();
        expect(mockEcommerceCheckoutRepository.processCheckout).toHaveBeenCalled();
        // Com frete, o pedido espera a loja confirmar: a corrida NÃO é aberta no checkout
        expect(mockDeliveryProvider.createDelivery).not.toHaveBeenCalled();
        expect(result.order_status).toBe("AWAITING_STORE_CONFIRMATION");
        expect(result.confirmation_deadline).toBe("2026-12-24T12:10:00.000Z");
    });

    it("deve lançar erro se o carrinho não for encontrado", async () => {
        // Arrange
        mockCartRepository.findCartById.mockResolvedValue(null);
        
        // Act & Assert
        await expect(processCartPaymentUseCase.execute({
            cart_uuid: new Uuid().uuid,
            payment_method_uuid: new Uuid().uuid,
            appUserInfoID: new Uuid().uuid,
            appUserUUID: new Uuid().uuid,
            incoming_pin: '1234',
            existing_pin: 'hash-do-pin'
        })).rejects.toThrow("Carrinho não encontrado.");
    });

    it("deve lançar erro se o carrinho não pertencer ao usuário", async () => {
        // Arrange
        const mockInput = {
            cart_uuid: new Uuid().uuid,
            payment_method_uuid: new Uuid().uuid,
            appUserInfoID: new Uuid().uuid,
            appUserUUID: new Uuid().uuid,
            incoming_pin: '1234',
            existing_pin: 'hash-do-pin'
        };

        mockCartRepository.findCartById.mockResolvedValue({
            user_info_uuid: { uuid: new Uuid().uuid }, // UUID diferente do input
            business_info_uuid: { uuid: new Uuid().uuid },
            items: []
        });

        // Act & Assert
        await expect(processCartPaymentUseCase.execute(mockInput))
            .rejects.toThrow("Este carrinho não pertence a este usuário.");
    });

    it("deve lançar erro se o saldo for insuficiente", async () => {
        // Arrange
        const mockInput = {
            cart_uuid: new Uuid().uuid,
            payment_method_uuid: new Uuid().uuid,
            appUserInfoID: new Uuid().uuid,
            appUserUUID: new Uuid().uuid,
            incoming_pin: '1234',
            existing_pin: 'hash-do-pin'
        };

        const benefitUuid = new Uuid().uuid;

        mockCartRepository.findCartById.mockResolvedValue({
            user_info_uuid: { uuid: mockInput.appUserInfoID },
            business_info_uuid: { uuid: new Uuid().uuid },
            items: [
                { quantity: 1, product: { price_in_cents: 2000 } } // Total 20 reais
            ],
            freight_amount: 1000, // + 10 reais de frete (Total: 3000)
            freight_quoted_at: new Date(),
            calculateTotalInCents: () => 2000
        });

        mockUserItemRepository.find.mockResolvedValue({
            uuid: new Uuid(),
            user_info_uuid: { uuid: mockInput.appUserInfoID },
            status: "active",
            item_category: "pre_pago",
            balance: 10, // Apenas 10 reais na conta (a entidade devolve reais)
            item_uuid: { uuid: benefitUuid }
        });

        mockPartnerConfigRepository.findByPartnerId.mockResolvedValue({
            items_uuid: [benefitUuid]
        });

        // Act & Assert
        await expect(processCartPaymentUseCase.execute(mockInput))
            .rejects.toThrow("Saldo insuficiente para realizar esta compra.");
    });

    it("deve recusar sem PIN, com PIN errado ou sem PIN cadastrado, antes de ler o carrinho ou mexer em dinheiro", async () => {
        const base = { cart_uuid: new Uuid().uuid, payment_method_uuid: new Uuid().uuid, appUserInfoID: new Uuid().uuid, appUserUUID: new Uuid().uuid };

        await expect(processCartPaymentUseCase.execute({ ...base, incoming_pin: '1234', existing_pin: null }))
            .rejects.toMatchObject({ statusCode: 403 });
        await expect(processCartPaymentUseCase.execute({ ...base, incoming_pin: '', existing_pin: 'hash' }))
            .rejects.toMatchObject({ statusCode: 400 });
        mockPinHasher.compare.mockResolvedValueOnce(false);
        await expect(processCartPaymentUseCase.execute({ ...base, incoming_pin: '0000', existing_pin: 'hash' }))
            .rejects.toMatchObject({ statusCode: 403, message: "PIN de transação inválido. Restam 4 tentativas." });

        expect(mockCartRepository.findCartById).not.toHaveBeenCalled();
        expect(mockEcommerceCheckoutRepository.processCheckout).not.toHaveBeenCalled();
    });
});
