import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { newDateF } from '../../../utils/date';

/**
 * Compra pelo carrinho (retirada no local, sem frete/entrega).
 * Os valores do banco estão em centavos; a API de métodos de pagamento devolve o saldo em centavos.
 */
describe('E2E - Compra pelo carrinho (checkout sem entrega)', () => {
    const ids = {
        category: uuidV4(), product: uuidV4(), partnerUser: uuidV4(),
        userAuth: uuidV4(), userInfo: uuidV4(),
        benefit: uuidV4(), otherBenefit: uuidV4(), cashbackItem: uuidV4(),
        benefitWallet: uuidV4(), otherWallet: uuidV4(), cashbackWallet: uuidV4(),
    };
    let businessId: string;
    let token: string;
    let correctAccountCreatedHere = false;

    // Produto de R$ 45,00; taxas 2,5% + 0,95% = 3,45% (155 centavos) e cashback do parceiro de 5% (225 centavos).
    // A plataforma devolve 20% da taxa como cashback (31 centavos).
    const PRICE = 4500;

    const wallet = (uuid: string) => prismaClient.userItem.findUnique({ where: { uuid } });
    const novoCarrinho = async (quantity = 1) => {
        await prismaClient.cartItem.deleteMany({ where: { cart: { user_info_uuid: ids.userInfo } } });
        await prismaClient.cart.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        const cart = await prismaClient.cart.create({
            data: { user_info_uuid: ids.userInfo, business_info_uuid: businessId, status: 'ACTIVE', created_at: newDateF(new Date()) },
        });
        await prismaClient.cartItem.create({ data: { cart_uuid: cart.uuid, product_uuid: ids.product, quantity } });
        return cart.uuid;
    };
    // Mostra a resposta da API quando o status não é o esperado (facilita achar a causa).
    const status = (res: request.Response) => ({ status: res.status, body: res.status >= 400 ? res.body : undefined });
    const pagar = (cart_uuid: string, payment_method_uuid: string) =>
        request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${token}`).send({ cart_uuid, payment_method_uuid, incoming_pin: '1234' });

    beforeAll(async () => {
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.address.update({
            where: { uuid: business.address_uuid },
            data: { line1: 'Rua Teste', line2: '100', line3: 'Sala 1', neighborhood: 'Centro', city: 'Campo Grande', state: 'MS', postal_code: '79000000' },
        });
        await prismaClient.businessAccount.create({ data: { business_info_uuid: businessId, balance: 0, status: 'active', created_at: newDateF(new Date()) } });
        await prismaClient.businessUser.create({
            data: { uuid: ids.partnerUser, business_info_uuid: businessId, name: 'Parceiro', user_name: 'parceiro_checkout', email: 'parceiro-checkout@teste.com', password: 'hash', is_admin: true, status: 'active' },
        });
        await prismaClient.partnerConfig.create({
            data: {
                business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefit],
                admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false,
                cashback_tax: 50000, created_at: newDateF(new Date()),
            },
        });
        if (!(await prismaClient.correctAccount.findFirst())) {
            await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: newDateF(new Date()) } });
            correctAccountCreatedHere = true;
        }

        await prismaClient.categories.create({ data: { uuid: ids.category, name: 'Categoria Checkout', is_active: true } });
        await prismaClient.products.create({
            data: {
                uuid: ids.product, category_uuid: ids.category, product_type: 'PHYSICAL', brand: 'Marca', name: 'Produto Checkout',
                description: 'Descrição', original_price: 5000, promotional_price: PRICE, discount: 100000, stock: 10,
                weight: '500', height: '10', width: '10', business_info_uuid: businessId, is_active: true,
                created_by_uuid: ids.partnerUser, updated_by_uuid: ids.partnerUser,
            },
        });

        await prismaClient.userInfo.create({ data: { uuid: ids.userInfo, document: '52998224725', full_name: 'Cliente Checkout', date_of_birth: '01/01/2000' } });
        await prismaClient.userAuth.create({
            data: { uuid: ids.userAuth, user_info_uuid: ids.userInfo, document: '52998224725', email: `cliente-${Date.now()}@teste.com`, password: 'hash', transaction_pin: await bcrypt.hash('1234', 4), is_active: true, is_email_verified: true },
        });
        for (const [uuid, name] of [[ids.benefit, 'Vale Checkout'], [ids.otherBenefit, 'Vale Não Aceito'], [ids.cashbackItem, 'Correct Checkout']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: newDateF(new Date()) } });
        }
        await prismaClient.userItem.create({ data: { uuid: ids.benefitWallet, user_info_uuid: ids.userInfo, item_uuid: ids.benefit, item_name: 'Vale Checkout', balance: 100000, status: 'active' } });
        await prismaClient.userItem.create({ data: { uuid: ids.otherWallet, user_info_uuid: ids.userInfo, item_uuid: ids.otherBenefit, item_name: 'Vale Não Aceito', balance: 100000, status: 'active' } });
        await prismaClient.userItem.create({ data: { uuid: ids.cashbackWallet, user_info_uuid: ids.userInfo, item_uuid: ids.cashbackItem, item_name: 'Correct', balance: 0, status: 'active' } });

        token = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);
    });

    afterAll(async () => {
        const orders = await prismaClient.ecommerceOrder.findMany({ where: { user_info_uuid: ids.userInfo }, select: { uuid: true, transaction_uuid: true } });
        const orderIds = orders.map(o => o.uuid);
        const txIds = orders.map(o => o.transaction_uuid);
        await prismaClient.delivery.deleteMany({ where: { ecommerce_order_uuid: { in: orderIds } } });
        await prismaClient.ecommerceOrderItem.deleteMany({ where: { ecommerce_order_uuid: { in: orderIds } } });
        await prismaClient.ecommerceOrder.deleteMany({ where: { uuid: { in: orderIds } } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txIds } } });
        await prismaClient.cartItem.deleteMany({ where: { cart: { user_info_uuid: ids.userInfo } } });
        await prismaClient.cart.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: ids.userAuth } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.userInfo } });
        await prismaClient.products.deleteMany({ where: { uuid: ids.product } });
        await prismaClient.categories.deleteMany({ where: { uuid: ids.category } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefit, ids.otherBenefit, ids.cashbackItem] } } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: businessId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.partnerUser } });
        await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: businessId } });
        if (correctAccountCreatedHere) await prismaClient.correctAccount.deleteMany({});
    });

    it('lista só os cartões aceitos pela loja, com o saldo em centavos', async () => {
        const cartId = await novoCarrinho();
        const res = await request(app).get(`/cart/${cartId}/payment-methods`).set('Authorization', `Bearer ${token}`);
        expect(status(res)).toEqual({ status: 200, body: undefined });
        expect(res.body.availableItems).toHaveLength(1);
        expect(res.body.availableItems[0]).toMatchObject({ user_benefit_uuid: ids.benefitWallet, balance: 100000 });
    });

    it('recusa pagar com um benefício que a loja não aceita', async () => {
        const res = await pagar(await novoCarrinho(), ids.otherWallet);
        expect(status(res)).toMatchObject({ status: 403 });
        expect((await wallet(ids.otherWallet))!.balance).toBe(100000);
    });

    it('recusa quando o saldo não cobre o total (saldo em reais x total em centavos)', async () => {
        await prismaClient.userItem.update({ where: { uuid: ids.benefitWallet }, data: { balance: PRICE - 1 } });
        const res = await pagar(await novoCarrinho(), ids.benefitWallet);
        expect(status(res)).toMatchObject({ status: 403 });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(PRICE - 1);
        await prismaClient.userItem.update({ where: { uuid: ids.benefitWallet }, data: { balance: 100000 } });
    });

    it('compra com saldo maior que o total: pedido pago, saldo debitado só o valor certo, estoque baixa, taxa e cashback corretos', async () => {
        const businessBefore = (await prismaClient.businessAccount.findFirst({ where: { business_info_uuid: businessId } }))!.balance;
        const cartId = await novoCarrinho();
        const res = await pagar(cartId, ids.benefitWallet);
        expect(status(res)).toEqual({ status: 201, body: undefined });

        const order = await prismaClient.ecommerceOrder.findUnique({ where: { uuid: res.body.ecommerce_order_uuid } });
        expect(order).toMatchObject({ status: 'PAID', total_items_amount: PRICE, freight_amount: 0 });

        const tx = (await prismaClient.transactions.findUnique({ where: { uuid: res.body.transaction_uuid } }))!;
        expect(tx.net_price).toBe(PRICE);
        expect(tx.original_price).toBe(PRICE);
        expect(tx.fee_amount).toBe(155);
        // cashback = 5% do parceiro (225) + 20% da taxa da plataforma (31)
        expect(tx.cashback).toBe(256);
        // a loja paga o próprio cashback: recebe valor - taxa - cashback dela (225)
        expect(tx.partner_credit_amount).toBe(PRICE - 155 - 225);
        expect(tx.platform_net_fee_amount).toBe(155 - 31);
        // a conta fecha: loja + plataforma + cashback do cliente = valor pago
        expect(tx.partner_credit_amount + tx.platform_net_fee_amount! + tx.cashback).toBe(PRICE);

        // Saldo do benefício: debitou exatamente R$ 45,00 (e não 100x isso)
        expect((await wallet(ids.benefitWallet))!.balance).toBe(100000 - PRICE);
        // Cashback entra na carteira Correct do usuário
        expect((await wallet(ids.cashbackWallet))!.balance).toBe(tx.cashback);
        // O parceiro recebe o que a transação informa
        const businessAfter = (await prismaClient.businessAccount.findFirst({ where: { business_info_uuid: businessId } }))!.balance;
        expect(businessAfter - businessBefore).toBe(tx.partner_credit_amount);

        expect((await prismaClient.products.findUnique({ where: { uuid: ids.product } }))!.stock).toBe(9);
        // o carrinho é liberado para a próxima compra: itens comprados saem dele e ficam só no pedido
        expect((await prismaClient.cart.findUnique({ where: { uuid: cartId } }))!.status).toBe('ACTIVE');
        expect(await prismaClient.cartItem.count({ where: { cart_uuid: cartId, deleted_at: null } })).toBe(0);
        expect(order!.uuid).not.toBe(cartId);
        expect(await prismaClient.ecommerceOrderItem.count({ where: { ecommerce_order_uuid: order!.uuid } })).toBe(1);
    });

    it('com a entrega desligada (sem frete) o carrinho não aciona o provedor de entrega e a entrega fica pendente', async () => {
        const delivery = await prismaClient.delivery.findFirst({ where: { Order: { user_info_uuid: ids.userInfo } } });
        // Registro criado como PENDING, sem id externo: nenhuma corrida foi pedida ao provedor.
        expect(delivery).toMatchObject({ provider: 'TAXIMACHINE', status: 'PENDING', external_delivery_id: null });
    });

    it('outro usuário não paga o carrinho de alguém', async () => {
        const cartId = await novoCarrinho();
        const strangerAuth = uuidV4();
        const strangerInfo = uuidV4();
        await prismaClient.userInfo.create({ data: { uuid: strangerInfo, document: '11144477735', full_name: 'Outro', date_of_birth: '01/01/2000' } });
        await prismaClient.userAuth.create({ data: { uuid: strangerAuth, user_info_uuid: strangerInfo, document: '11144477735', email: `outro-${Date.now()}@teste.com`, password: 'hash', transaction_pin: await bcrypt.hash('1234', 4), is_active: true, is_email_verified: true } });
        const strangerToken = new AppUserJWToken().create({ uuid: { uuid: strangerAuth } } as any);
        const res = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${strangerToken}`).send({ cart_uuid: cartId, payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
        expect(status(res)).toMatchObject({ status: 403 });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(100000 - PRICE);
        await prismaClient.userAuth.deleteMany({ where: { uuid: strangerAuth } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: strangerInfo } });
    });

    it('segunda compra na mesma loja (pelo caminho do app): vira um pedido novo, cobra só os itens novos e não repete os da primeira', async () => {
        // começa do zero para o teste não depender dos anteriores
        await prismaClient.cartItem.deleteMany({ where: { cart: { user_info_uuid: ids.userInfo } } });
        await prismaClient.cart.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        const add = () => request(app).post('/ecommerce/cart/item').set('Authorization', `Bearer ${token}`).send({ productId: ids.product, businessId, quantity: 1 });
        const balance = async () => (await wallet(ids.benefitWallet))!.balance;

        const first = await add();
        expect(first.status).toBe(200);
        const pay1 = await pagar(first.body.cartId, ids.benefitWallet);
        expect(status(pay1)).toEqual({ status: 201, body: undefined });
        const afterFirst = await balance();

        // volta à mesma loja e compra de novo
        const second = await add();
        expect(second.status).toBe(200);
        expect(second.body.items).toHaveLength(1); // só o item novo, não o da compra anterior
        expect(second.body.total).toBe(PRICE / 100);

        const pay2 = await pagar(second.body.cartId, ids.benefitWallet);
        expect(status(pay2)).toEqual({ status: 201, body: undefined });
        expect(pay2.body.ecommerce_order_uuid).not.toBe(pay1.body.ecommerce_order_uuid);
        expect(await balance()).toBe(afterFirst - PRICE);
    });

    it('toque duplo em pagar (duas chamadas ao mesmo tempo no mesmo carrinho): cobra uma vez só e cria um pedido só', async () => {
        const cartId = await novoCarrinho();
        const before = (await wallet(ids.benefitWallet))!.balance;
        const stockBefore = (await prismaClient.products.findUnique({ where: { uuid: ids.product } }))!.stock;
        const ordersBefore = await prismaClient.ecommerceOrder.count({ where: { user_info_uuid: ids.userInfo } });

        const results = await Promise.all([pagar(cartId, ids.benefitWallet), pagar(cartId, ids.benefitWallet), pagar(cartId, ids.benefitWallet)]);
        const codes = results.map(r => r.status).sort();

        expect(codes.filter(c => c === 201)).toHaveLength(1);
        expect(codes.filter(c => c >= 400)).toHaveLength(2);
        expect((await wallet(ids.benefitWallet))!.balance).toBe(before - PRICE);
        expect((await prismaClient.products.findUnique({ where: { uuid: ids.product } }))!.stock).toBe(stockBefore - 1);
        expect(await prismaClient.ecommerceOrder.count({ where: { user_info_uuid: ids.userInfo } })).toBe(ordersBefore + 1);
    });
});
