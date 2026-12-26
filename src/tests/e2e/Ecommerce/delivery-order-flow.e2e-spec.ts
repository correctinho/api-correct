import { EcommerceOrderPrismaRepository } from '../../../modules/Ecommerce/Orders/repositories/ecommerce-order-prisma.repository';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { FakeDeliveryProvider } from '../../../infra/providers/deliveries/FakeDeliveryProvider';
import { FakeMailProvider } from '../../../infra/providers/MailProvider/implementations/FakeMailProvider';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { newDateF } from '../../../utils/date';
import { orderRepository } from '../../../modules/Ecommerce/Orders/usecases';

/**
 * Pedido com entrega: o dinheiro fica em custódia até a entrega ser finalizada.
 *  compra -> (loja confirma em 10 min) -> corrida na Machine -> finalizada: repassa | cancelada/recusada/prazo: estorna.
 * A Machine é simulada (DELIVERY_PROVIDER=fake).
 */
describe('E2E - Pedido com entrega (custódia, confirmação da loja, liberação e estorno)', () => {
    const ids = {
        category: uuidV4(), product: uuidV4(), partnerUser: uuidV4(), strangerUser: uuidV4(),
        userAuth: uuidV4(), userInfo: uuidV4(), benefit: uuidV4(), cashbackItem: uuidV4(),
        benefitWallet: uuidV4(), cashbackWallet: uuidV4(), destAddress: uuidV4(),
    };
    let businessId: string;
    let strangerBusinessId: string;
    let muralhaBusinessId: string;
    let muralhaAccountId: string;
    let correctAccountId: string;
    let correctAccountCreatedHere = false;
    let userToken: string;
    let storeToken: string;
    let strangerStoreToken: string;
    let counter = 700000;

    // Produto R$ 45,00 + frete R$ 8,00 = R$ 53,00. Taxa 3,45% só sobre os produtos (155), cashback 256.
    const PRICE = 4500;
    const FREIGHT = 800;
    const TOTAL = PRICE + FREIGHT;
    const FEE_PLATFORM_NET = 124;
    const PARTNER_CREDIT = 4120; // 4500 - taxa 155 - cashback da loja 225 (a loja paga o próprio cashback)
    const CASHBACK = 256;

    const wallet = (uuid: string) => prismaClient.userItem.findUnique({ where: { uuid } });
    const partnerBalance = async () => (await prismaClient.businessAccount.findFirst({ where: { business_info_uuid: businessId } }))!.balance;
    const muralhaBalance = async () => (await prismaClient.businessAccount.findUnique({ where: { uuid: muralhaAccountId } }))!.balance;
    const platformBalance = async () => (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountId } }))!.balance;
    const order = (uuid: string) => prismaClient.ecommerceOrder.findUnique({ where: { uuid }, include: { Custody: true, Delivery: true } });
    const stock = async () => (await prismaClient.products.findUnique({ where: { uuid: ids.product } }))!.stock;
    const status = (res: request.Response) => ({ status: res.status, body: res.status >= 400 ? res.body : undefined });

    const novoCarrinho = async () => {
        await prismaClient.cartItem.deleteMany({ where: { cart: { user_info_uuid: ids.userInfo } } });
        await prismaClient.cart.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        const cart = await prismaClient.cart.create({
            data: {
                user_info_uuid: ids.userInfo, business_info_uuid: businessId, status: 'ACTIVE', created_at: newDateF(new Date()),
                freight_amount: FREIGHT, freight_estimated_minutes: 25, freight_quoted_at: new Date(), destination_address_uuid: ids.destAddress,
            },
        });
        await prismaClient.cartItem.create({ data: { cart_uuid: cart.uuid, product_uuid: ids.product, quantity: 1 } });
        return cart.uuid;
    };
    const comprar = async () => {
        const res = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`)
            .send({ cart_uuid: await novoCarrinho(), payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
        expect(status(res)).toEqual({ status: 201, body: undefined });
        return res.body.ecommerce_order_uuid as string;
    };
    const confirmar = (orderId: string, token = storeToken) =>
        request(app).post(`/ecommerce/orders/${orderId}/confirm`).set('Authorization', `Bearer ${token}`);
    const chamar = (orderId: string, token = storeToken) =>
        request(app).post(`/ecommerce/orders/${orderId}/call-courier`).set('Authorization', `Bearer ${token}`);
    const recusar = (orderId: string, token = storeToken) =>
        request(app).post(`/ecommerce/orders/${orderId}/reject`).set('Authorization', `Bearer ${token}`);
    const webhook = (requestId: string, code: string, minute: number) =>
        request(app).post(`/webhooks/taximachine?token=${process.env.TAXIMACHINE_WEBHOOK_SECRET}`)
            .send({ datetime: `2026-12-24T10:${String(minute).padStart(2, '0')}:00Z`, event_id: uuidV4(), request_id: Number(requestId), status_code: code, status_label: 'X' });
    const cron = () => request(app).post('/cron/ecommerce/expire-orders').set('x-cron-secret', process.env.CRON_SECRET!);
    const comprarEConfirmar = async () => {
        const orderId = await comprar();
        expect(status(await confirmar(orderId))).toEqual({ status: 200, body: undefined });
        expect(status(await chamar(orderId))).toEqual({ status: 200, body: undefined });
        return { orderId, externalId: (await order(orderId))!.Delivery!.external_delivery_id! };
    };

    beforeAll(async () => {
        process.env.DELIVERY_PROVIDER = 'fake';
        process.env.DELIVERY_ENABLED = 'true';
        process.env.MAIL_PROVIDER = 'fake';
        process.env.DELIVERY_ALERT_EMAIL = 'equipe-alerta@teste.com';
        process.env.TAXIMACHINE_WEBHOOK_SECRET = 'segredo-teste-fluxo-entrega';
        process.env.CRON_SECRET = 'cron-segredo-teste';
        process.env.DELIVERY_CONFIRMATION_MINUTES = '10';

        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.address.update({
            where: { uuid: business.address_uuid },
            data: { line1: 'Rua Loja', line2: '100', line3: 'Sala 1', neighborhood: 'Centro', city: 'Campo Grande', state: 'MS', postal_code: '79000000', country: 'Brasil', latitude: -20.46, longitude: -54.61 },
        });
        await prismaClient.businessAccount.create({ data: { business_info_uuid: businessId, balance: 0, status: 'active', created_at: newDateF(new Date()) } });
        await prismaClient.businessUser.create({
            data: { uuid: ids.partnerUser, business_info_uuid: businessId, name: 'Loja', user_name: 'loja_entrega', email: 'loja-entrega@teste.com', password: 'hash', is_admin: true, status: 'active' },
        });
        await prismaClient.partnerConfig.create({
            data: {
                business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefit],
                admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false,
                cashback_tax: 50000, dispatch_address_uuid: business.address_uuid, created_at: newDateF(new Date()),
            },
        });

        const stranger = await createTestBusinessInfo({ status: 'active' });
        strangerBusinessId = stranger.uuid;
        await prismaClient.businessUser.create({
            data: { uuid: ids.strangerUser, business_info_uuid: strangerBusinessId, name: 'Outra loja', user_name: 'outra_loja_entrega', email: 'outra-entrega@teste.com', password: 'hash', is_admin: true, status: 'active' },
        });

        // Muralha: empresa de entregas que recebe o frete
        const muralha = await createTestBusinessInfo({ status: 'active' });
        muralhaBusinessId = muralha.uuid;
        const muralhaAccount = await prismaClient.businessAccount.create({ data: { business_info_uuid: muralhaBusinessId, balance: 0, status: 'active', created_at: newDateF(new Date()) } });
        muralhaAccountId = muralhaAccount.uuid;
        process.env.MURALHA_ACCOUNT_UUID = muralhaAccountId;

        const existing = await prismaClient.correctAccount.findFirst();
        if (existing) correctAccountId = existing.uuid;
        else {
            correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: newDateF(new Date()) } })).uuid;
            correctAccountCreatedHere = true;
        }

        await prismaClient.address.create({
            data: { uuid: ids.destAddress, line1: 'Rua Cliente', line2: '55', line3: 'Casa', neighborhood: 'Jardim', city: 'Campo Grande', state: 'MS', postal_code: '79010000', country: 'Brasil', latitude: -20.47, longitude: -54.62 },
        });
        await prismaClient.categories.create({ data: { uuid: ids.category, name: 'Categoria Entrega', is_active: true } });
        await prismaClient.products.create({
            data: {
                uuid: ids.product, category_uuid: ids.category, product_type: 'PHYSICAL', brand: 'Marca', name: 'Produto Entrega',
                description: 'Descrição', original_price: 5000, promotional_price: PRICE, discount: 100000, stock: 50,
                weight: '500', height: '10', width: '10', business_info_uuid: businessId, is_active: true,
                created_by_uuid: ids.partnerUser, updated_by_uuid: ids.partnerUser,
            },
        });

        await prismaClient.userInfo.create({ data: { uuid: ids.userInfo, document: '52998224725', full_name: 'Cliente Entrega', phone: '67999990000', date_of_birth: '01/01/2000' } });
        await prismaClient.userAuth.create({
            data: { uuid: ids.userAuth, user_info_uuid: ids.userInfo, document: '52998224725', email: `cliente-ent-${Date.now()}@teste.com`, password: 'hash', transaction_pin: await bcrypt.hash('1234', 4), is_active: true, is_email_verified: true },
        });
        for (const [uuid, name] of [[ids.benefit, 'Vale Entrega'], [ids.cashbackItem, 'Correct Entrega']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: newDateF(new Date()) } });
        }
        await prismaClient.userItem.create({ data: { uuid: ids.benefitWallet, user_info_uuid: ids.userInfo, item_uuid: ids.benefit, item_name: 'Vale Entrega', balance: 1000000, status: 'active' } });
        await prismaClient.userItem.create({ data: { uuid: ids.cashbackWallet, user_info_uuid: ids.userInfo, item_uuid: ids.cashbackItem, item_name: 'Correct', balance: 0, status: 'active' } });

        userToken = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);
        storeToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.partnerUser }, business_info_uuid: { uuid: businessId } } as any);
        strangerStoreToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.strangerUser }, business_info_uuid: { uuid: strangerBusinessId } } as any);
    });

    beforeEach(() => { FakeDeliveryProvider.reset(); FakeMailProvider.reset(); });

    afterAll(async () => {
        const orders = await prismaClient.ecommerceOrder.findMany({ where: { user_info_uuid: ids.userInfo }, select: { uuid: true, transaction_uuid: true } });
        const orderIds = orders.map(o => o.uuid);
        const txIds = orders.map(o => o.transaction_uuid);
        await prismaClient.deliveryWebhookEvent.deleteMany({ where: { delivery_uuid: { not: null }, request_id: { startsWith: '8' } } });
        await prismaClient.ecommerceOrderCustody.deleteMany({ where: { ecommerce_order_uuid: { in: orderIds } } });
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
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefit, ids.cashbackItem] } } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: businessId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [ids.partnerUser, ids.strangerUser] } } });
        await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: { in: [businessId, muralhaBusinessId] } } });
        await prismaClient.address.deleteMany({ where: { uuid: ids.destAddress } });
        if (correctAccountCreatedHere) await prismaClient.correctAccount.deleteMany({});
    });

    it('compra com frete: o dinheiro sai do usuário e fica em custódia, sem repassar a ninguém e sem chamar a Machine', async () => {
        const [userBefore, partnerBefore, muralhaBefore, platformBefore, stockBefore] =
            [(await wallet(ids.benefitWallet))!.balance, await partnerBalance(), await muralhaBalance(), await platformBalance(), await stock()];

        const orderId = await comprar();
        const o = (await order(orderId))!;

        expect(o).toMatchObject({ status: 'AWAITING_STORE_CONFIRMATION', total_items_amount: PRICE, freight_amount: FREIGHT });
        const minutesToDeadline = (o.confirmation_deadline!.getTime() - Date.now()) / 60000;
        expect(minutesToDeadline).toBeGreaterThan(9);
        expect(minutesToDeadline).toBeLessThanOrEqual(10);
        expect(o.Custody).toMatchObject({ status: 'HELD', amount_held: TOTAL, user_item_uuid: ids.benefitWallet });
        expect(o.Delivery).toMatchObject({ status: 'PENDING', external_delivery_id: null });
        expect((await prismaClient.transactions.findUnique({ where: { uuid: o.transaction_uuid } }))!.status).toBe('pending');

        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore - TOTAL);
        expect((await wallet(ids.cashbackWallet))!.balance).toBe(0);
        expect(await partnerBalance()).toBe(partnerBefore);
        expect(await muralhaBalance()).toBe(muralhaBefore);
        expect(await platformBalance()).toBe(platformBefore);
        expect(await stock()).toBe(stockBefore - 1);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('só a loja dona do pedido confirma: outra loja recebe 404 e nada acontece', async () => {
        const orderId = await comprar();
        const res = await confirmar(orderId, strangerStoreToken);
        expect(status(res)).toMatchObject({ status: 404 });
        expect((await order(orderId))!.status).toBe('AWAITING_STORE_CONFIRMATION');
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('loja aceita o pedido: vai para preparo com prazo, o entregador NÃO é chamado, e aceitar de novo dá 409', async () => {
        const orderId = await comprar();
        const res = await confirmar(orderId);
        expect(status(res)).toEqual({ status: 200, body: undefined });
        expect(res.body.status).toBe('PREPARING');

        const o = (await order(orderId))!;
        expect(o.status).toBe('PREPARING');
        expect(o.confirmed_at).not.toBeNull();
        expect(o.courier_called_at).toBeNull();
        expect(o.Delivery!.external_delivery_id).toBeNull();
        expect(o.preparation_deadline!.getTime()).toBeGreaterThan(Date.now() + 55 * 60 * 1000);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
        expect(o.Custody!.status).toBe('HELD');

        expect(status(await confirmar(orderId))).toMatchObject({ status: 409 });
    });

    it('loja chama o entregador: a corrida é aberta uma vez, o id fica no pedido, e chamar de novo dá 409', async () => {
        const orderId = await comprar();
        expect(status(await chamar(orderId))).toMatchObject({ status: 409 }); // ainda não aceitou
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);

        await confirmar(orderId);
        expect(status(await chamar(orderId, strangerStoreToken))).toMatchObject({ status: 404 });
        const res = await chamar(orderId);
        expect(status(res)).toEqual({ status: 200, body: undefined });

        const o = (await order(orderId))!;
        expect(o.status).toBe('PREPARING');
        expect(o.courier_called_at).not.toBeNull();
        expect(o.Delivery!.external_delivery_id).toBe(res.body.external_delivery_id);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(1);
        expect(FakeDeliveryProvider.createCalls[0].destination).toMatchObject({ name: 'Cliente Entrega', phone: '67999990000', address: 'Rua Cliente, 55' });

        expect(status(await chamar(orderId))).toMatchObject({ status: 409 });
        expect(FakeDeliveryProvider.createCalls).toHaveLength(1);
    });

    it('dois cliques simultâneos em "Chamar entregador" abrem uma única corrida', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        const results = await Promise.all([chamar(orderId), chamar(orderId), chamar(orderId)]);
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(1);
    });

    it('entrega finalizada: repassa parceiro, plataforma, frete da Muralha e cashback, uma única vez', async () => {
        const { orderId, externalId } = await comprarEConfirmar();
        const [partnerBefore, muralhaBefore, platformBefore, cashbackBefore] =
            [await partnerBalance(), await muralhaBalance(), await platformBalance(), (await wallet(ids.cashbackWallet))!.balance];

        expect((await webhook(externalId, 'A', 1)).status).toBe(200);
        expect((await webhook(externalId, 'E', 2)).status).toBe(200);
        expect((await order(orderId))!.status).toBe('IN_TRANSIT');
        // em trânsito o dinheiro continua retido
        expect(await partnerBalance()).toBe(partnerBefore);
        expect(await muralhaBalance()).toBe(muralhaBefore);

        expect((await webhook(externalId, 'F', 3)).status).toBe(200);
        const o = (await order(orderId))!;
        expect(o.status).toBe('DELIVERED');
        expect(o.Custody!.status).toBe('RELEASED');
        expect((await prismaClient.transactions.findUnique({ where: { uuid: o.transaction_uuid } }))!.status).toBe('success');

        // a conta fecha: tudo que sai do cliente (produtos + frete) é igual ao que os quatro recebem
        expect(PARTNER_CREDIT + FEE_PLATFORM_NET + CASHBACK + FREIGHT).toBe(TOTAL);
        expect(await partnerBalance()).toBe(partnerBefore + PARTNER_CREDIT);
        expect(await muralhaBalance()).toBe(muralhaBefore + FREIGHT);
        expect(await platformBalance()).toBe(platformBefore + FEE_PLATFORM_NET);
        expect((await wallet(ids.cashbackWallet))!.balance).toBe(cashbackBefore + CASHBACK);

        // histórico do frete da Muralha e do parceiro
        const hist = await prismaClient.businessAccountHistory.findMany({ where: { related_transaction_uuid: o.transaction_uuid } });
        expect(hist.map(h => h.amount).sort((a, b) => a - b)).toEqual([FREIGHT, PARTNER_CREDIT]);

        // um segundo "finalizada" (evento novo) não paga de novo
        expect((await webhook(externalId, 'F', 4)).status).toBe(200);
        expect(await partnerBalance()).toBe(partnerBefore + PARTNER_CREDIT);
        expect(await muralhaBalance()).toBe(muralhaBefore + FREIGHT);
        expect((await wallet(ids.cashbackWallet))!.balance).toBe(cashbackBefore + CASHBACK);
    });

    it('entrega cancelada na Machine: estorno total ao usuário, estoque volta, ninguém recebe nada', async () => {
        const { orderId, externalId } = await comprarEConfirmar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance; // já sem o valor da compra
        const [partnerBefore, muralhaBefore, platformBefore, cashbackBefore, stockBefore] =
            [await partnerBalance(), await muralhaBalance(), await platformBalance(), (await wallet(ids.cashbackWallet))!.balance, await stock()];

        expect((await webhook(externalId, 'C', 1)).status).toBe(200);

        const o = (await order(orderId))!;
        expect(o).toMatchObject({ status: 'CANCELED', cancel_reason: 'DELIVERY_CANCELLED' });
        expect(o.canceled_at).not.toBeNull();
        expect(o.Custody!.status).toBe('REFUNDED');
        expect(o.Delivery!.status).toBe('CANCELLED');
        expect((await prismaClient.transactions.findUnique({ where: { uuid: o.transaction_uuid } }))!.status).toBe('cancelled');
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(await stock()).toBe(stockBefore + 1);
        expect(await partnerBalance()).toBe(partnerBefore);
        expect(await muralhaBalance()).toBe(muralhaBefore);
        expect(await platformBalance()).toBe(platformBefore);
        expect((await wallet(ids.cashbackWallet))!.balance).toBe(cashbackBefore);
        const refund = await prismaClient.userItemHistory.findFirst({ where: { related_transaction_uuid: o.transaction_uuid, event_type: 'REFUND_RECEIVED' } });
        expect(refund!.amount).toBe(TOTAL);

        // repetir o cancelamento não devolve de novo
        await webhook(externalId, 'C', 2);
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
    });

    it('nenhum entregador aceitou (status N da Machine): estorno total', async () => {
        const { orderId, externalId } = await comprarEConfirmar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        expect((await webhook(externalId, 'N', 1)).status).toBe(200);
        expect((await order(orderId))).toMatchObject({ status: 'CANCELED', cancel_reason: 'NO_DRIVER_ACCEPTED' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
    });

    it('loja recusa: estorno total, e recusar de novo ou confirmar depois dá 409', async () => {
        const orderId = await comprar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        const res = await recusar(orderId);
        expect(status(res)).toEqual({ status: 200, body: undefined });

        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'STORE_REJECTED' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(status(await recusar(orderId))).toMatchObject({ status: 409 });
        expect(status(await confirmar(orderId))).toMatchObject({ status: 409 });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('confirmar depois do prazo: recusado na hora, pedido cancelado e valor devolvido', async () => {
        const orderId = await comprar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { confirmation_deadline: new Date(Date.now() - 1000) } });

        expect(status(await confirmar(orderId))).toMatchObject({ status: 409 });
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'STORE_TIMEOUT' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('Machine fora do ar ao chamar o entregador: 502, o pedido segue em preparo e a loja pode tentar de novo', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        FakeDeliveryProvider.failCreate = true;
        expect(status(await chamar(orderId))).toMatchObject({ status: 502 });
        const o = (await order(orderId))!;
        expect(o.status).toBe('PREPARING');
        expect(o.courier_called_at).toBeNull();
        expect(o.Custody!.status).toBe('HELD');
        expect(o.Delivery!.external_delivery_id).toBeNull();

        FakeDeliveryProvider.failCreate = false;
        expect(status(await chamar(orderId))).toEqual({ status: 200, body: undefined });
        expect((await order(orderId))!.courier_called_at).not.toBeNull();
    });

    it('cron: pedido que a loja não confirmou no prazo é estornado', async () => {
        const orderId = await comprar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { confirmation_deadline: new Date(Date.now() - 60000) } });

        const res = await cron();
        expect(status(res)).toEqual({ status: 200, body: undefined });
        expect(res.body.result.expiredStoreTimeout).toBeGreaterThanOrEqual(1);
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'STORE_TIMEOUT' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);

        // rodar de novo não devolve outra vez
        await cron();
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
    });

    it('cron: sem chave secreta é 401', async () => {
        expect((await request(app).post('/cron/ecommerce/expire-orders')).status).toBe(401);
    });

    it('cron: corrida que ninguém aceitou no prazo é cancelada na Machine e estornada; se a Machine recusar o cancelamento, não estorna', async () => {
        const { orderId, externalId } = await comprarEConfirmar();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { courier_called_at: new Date(Date.now() - 60 * 60 * 1000) } });

        FakeDeliveryProvider.failCancel = true;
        await cron();
        expect((await order(orderId))!.status).toBe('PREPARING');
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);

        FakeDeliveryProvider.failCancel = false;
        await cron();
        expect(FakeDeliveryProvider.cancelCalls).toContain(externalId);
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'NO_DRIVER_ACCEPTED' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
    });

    it('cron: corrida já aceita por um entregador não é cancelada nem estornada', async () => {
        const { orderId, externalId } = await comprarEConfirmar();
        await webhook(externalId, 'A', 1);
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { courier_called_at: new Date(Date.now() - 60 * 60 * 1000) } });
        await cron();
        expect(FakeDeliveryProvider.cancelCalls).not.toContain(externalId);
        expect((await order(orderId))!.status).toBe('PREPARING');
    });

    it('corrida entre recusar e confirmar: o estorno pedido com o status antigo é desfeito por inteiro e o dinheiro continua em custódia', async () => {
        const { orderId } = await comprarEConfirmar(); // já está PREPARING, com corrida aberta
        const userBefore = (await wallet(ids.benefitWallet))!.balance;

        // Quem leu o pedido como "aguardando" tenta estornar depois de a loja ter confirmado
        const result = await orderRepository.refund(orderId, 'STORE_REJECTED', ['AWAITING_STORE_CONFIRMATION']);
        expect(result).toBe('NOT_ALLOWED');

        const o = (await order(orderId))!;
        expect(o.status).toBe('PREPARING');
        expect(o.Custody!.status).toBe('HELD');
        expect(o.Delivery!.status).not.toBe('CANCELLED');
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);
    });

    it('sem conta da Muralha configurada: a compra com frete é recusada (503) antes de debitar qualquer valor', async () => {
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        const saved = process.env.MURALHA_ACCOUNT_UUID;
        process.env.MURALHA_ACCOUNT_UUID = '';
        const res = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`)
            .send({ cart_uuid: await novoCarrinho(), payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
        process.env.MURALHA_ACCOUNT_UUID = saved;
        expect(status(res)).toMatchObject({ status: 503 });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);
    });

    it('chave geral desligada (DELIVERY_ENABLED): sem cotação de frete e sem compra com entrega, nada é debitado', async () => {
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        process.env.DELIVERY_ENABLED = 'false';
        try {
            const pay = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`)
                .send({ cart_uuid: await novoCarrinho(), payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
            expect(status(pay)).toMatchObject({ status: 503 });
            const quote = await request(app).post(`/ecommerce/cart/${await novoCarrinho()}/quote-freight`).set('Authorization', `Bearer ${userToken}`).send({});
            expect(quote.status).toBe(503);
        } finally {
            process.env.DELIVERY_ENABLED = 'true';
        }
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);
    });

    const storeEmail = async () => (await prismaClient.businessInfo.findUnique({ where: { uuid: businessId } }))!.email;

    it('a loja recebe e-mail do pedido novo, com itens, total e prazo, sem endereço nem telefone do cliente', async () => {
        const orderId = await comprar();
        const mails = FakeMailProvider.to(await storeEmail());
        expect(mails).toHaveLength(1);
        expect(mails[0].subject).toMatch(/Novo pedido com entrega/);
        expect(mails[0].body).toMatch(/Total:/);
        expect(mails[0].body).toMatch(/Confirme até/);
        expect(mails[0].body).not.toMatch(/Rua|latitude|line1/);
        expect(orderId).toBeTruthy();
    });

    it('e-mail com falha no envio não derruba a compra', async () => {
        const spy = jest.spyOn(FakeMailProvider.prototype, 'sendMail').mockRejectedValueOnce(new Error('SMTP fora do ar'));
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        const orderId = await comprar();
        spy.mockRestore();
        expect((await order(orderId))!.status).toBe('AWAITING_STORE_CONFIRMATION');
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore - TOTAL);
    });

    it('lista da loja: mostra o pedido com contador; antes de confirmar não mostra endereço completo nem telefone; depois mostra', async () => {
        const orderId = await comprar();
        const list = () => request(app).get('/ecommerce/orders/business?status=AWAITING_STORE_CONFIRMATION,PREPARING').set('Authorization', `Bearer ${storeToken}`);

        const before = await list();
        expect(status(before)).toEqual({ status: 200, body: undefined });
        const mine = before.body.data.find((o: any) => o.uuid === orderId);
        expect(mine).toMatchObject({ status: 'AWAITING_STORE_CONFIRMATION', total_cents: TOTAL, freight_cents: FREIGHT });
        expect(mine.seconds_remaining).toBeGreaterThan(0);
        expect(mine.customer_phone).toBeNull();
        expect(mine.destination.address).toBeNull();

        await confirmar(orderId);
        const after = (await list()).body.data.find((o: any) => o.uuid === orderId);
        expect(after.status).toBe('PREPARING');
        expect(after.seconds_remaining).toBeNull();
        expect(after.preparation_seconds_remaining).toBeGreaterThan(0);
        expect(after.courier_called).toBe(false);
        expect(after.destination.address).toBeTruthy();
    });

    it('lista da loja só traz pedidos da própria loja; filtro inválido é 400; sem login é 401', async () => {
        const orderId = await comprar();
        const other = await request(app).get('/ecommerce/orders/business').set('Authorization', `Bearer ${strangerStoreToken}`);
        expect(other.status).toBe(200);
        expect(other.body.data.find((o: any) => o.uuid === orderId)).toBeUndefined();
        expect((await request(app).get('/ecommerce/orders/business?status=QUALQUER').set('Authorization', `Bearer ${storeToken}`)).status).toBe(400);
        expect((await request(app).get('/ecommerce/orders/business')).status).toBe(401);
    });

    it('lista do cliente: mostra só os pedidos dele, com status e contador', async () => {
        const orderId = await comprar();
        const res = await request(app).get('/ecommerce/orders/mine').set('Authorization', `Bearer ${userToken}`);
        expect(status(res)).toEqual({ status: 200, body: undefined });
        expect(res.body.data.find((o: any) => o.uuid === orderId)).toMatchObject({ status: 'AWAITING_STORE_CONFIRMATION', total_cents: TOTAL });
        expect(res.body.meta.total_records).toBeGreaterThanOrEqual(1);
        expect((await request(app).get('/ecommerce/orders/mine').set('Authorization', `Bearer ${storeToken}`)).status).toBe(401);
    });

    it('cron: lembra a loja por e-mail uma única vez perto do fim do prazo', async () => {
        const orderId = await comprar();
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { confirmation_deadline: new Date(Date.now() + 2 * 60 * 1000) } });
        FakeMailProvider.reset();
        const lembretes = async () => FakeMailProvider.to(await storeEmail()).filter(m => /Lembrete/.test(m.subject));

        expect((await cron()).body.result.remindersSent).toBeGreaterThanOrEqual(1);
        expect(await lembretes()).toHaveLength(1);
        await cron();
        expect(await lembretes()).toHaveLength(1);
    });

    it('cron: pedido confirmado que ficou sem id de corrida gera um alerta interno, uma única vez', async () => {
        const { orderId } = await comprarEConfirmar();
        await prismaClient.delivery.update({ where: { ecommerce_order_uuid: orderId }, data: { external_delivery_id: null } });
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { courier_called_at: new Date(Date.now() - 10 * 60 * 1000) } });
        FakeMailProvider.reset();

        expect((await cron()).body.result.stuckWithoutDeliveryId).toBeGreaterThanOrEqual(1);
        await cron();
        expect(FakeMailProvider.to('equipe-alerta@teste.com').filter(m => m.subject.includes(orderId))).toHaveLength(1);
    });

    it('PIN: sem PIN é 400, PIN errado é 403, e nada é debitado nem criado', async () => {
        const cartId = await novoCarrinho();
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        const ordersBefore = await prismaClient.ecommerceOrder.count({ where: { user_info_uuid: ids.userInfo } });
        const pay = (body: object) => request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`).send({ cart_uuid: cartId, payment_method_uuid: ids.benefitWallet, ...body });

        expect((await pay({})).status).toBe(400);
        const wrong = await pay({ incoming_pin: '0000' });
        expect(wrong.status).toBe(403);
        expect(wrong.body.error).toMatch(/PIN/);

        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);
        expect(await prismaClient.ecommerceOrder.count({ where: { user_info_uuid: ids.userInfo } })).toBe(ordersBefore);
        expect(FakeMailProvider.sent).toHaveLength(0);
    });

    it('cotação de frete vencida (mais de 15 min): compra recusada com 409 e nada é debitado', async () => {
        const cartId = await novoCarrinho();
        await prismaClient.cart.update({ where: { uuid: cartId }, data: { freight_quoted_at: new Date(Date.now() - 20 * 60 * 1000) } });
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        const res = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`)
            .send({ cart_uuid: cartId, payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
        expect(status(res)).toMatchObject({ status: 409 });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore);
    });

    it('detalhe do carrinho informa se a entrega está disponível (chave geral ligada e loja com endereço de despacho)', async () => {
        const cartId = await novoCarrinho();
        const get = () => request(app).get(`/ecommerce/cart/${cartId}`).set('Authorization', `Bearer ${userToken}`);
        expect((await get()).body.deliveryAvailable).toBe(true);

        process.env.DELIVERY_ENABLED = 'false';
        try { expect((await get()).body.deliveryAvailable).toBe(false); } finally { process.env.DELIVERY_ENABLED = 'true'; }

        const config = await prismaClient.partnerConfig.findFirst({ where: { business_info_uuid: businessId } });
        await prismaClient.partnerConfig.update({ where: { uuid: config!.uuid }, data: { dispatch_address_uuid: null } });
        try { expect((await get()).body.deliveryAvailable).toBe(false); }
        finally { await prismaClient.partnerConfig.update({ where: { uuid: config!.uuid }, data: { dispatch_address_uuid: config!.dispatch_address_uuid } }); }
    });

    it('cotação de frete exige rua, número, bairro, cidade e estado', async () => {
        const cartId = await novoCarrinho();
        const quote = (body: object) => request(app).post(`/ecommerce/cart/${cartId}/quote-freight`).set('Authorization', `Bearer ${userToken}`).send(body);
        const full = { destination_street: 'Rua A', destination_number: '10', destination_neighborhood: 'Centro', destination_city: 'Campo Grande', destination_state: 'MS', destination_cep: '79002000', destination_lat: -20.46, destination_lng: -54.61 };

        expect((await quote({ ...full, destination_city: '' })).status).toBe(400);
        expect((await quote({ ...full, destination_state: undefined })).status).toBe(400);
        expect((await quote({ ...full, destination_number: '' })).status).toBe(400);
        const ok = await quote(full); // sem país: assume Brasil
        expect(status(ok)).toEqual({ status: 200, body: undefined });
        expect(ok.body.freight_amount).toBeGreaterThan(0);
    });

    it('cotação: só o dono do carrinho cota (outro usuário recebe 404 e o carrinho não muda); número JSON é aceito', async () => {
        const cartId = await novoCarrinho();
        const before = await prismaClient.cart.findUnique({ where: { uuid: cartId } });
        const strangerAuth = uuidV4(); const strangerInfo = uuidV4();
        await prismaClient.userInfo.create({ data: { uuid: strangerInfo, document: '11144477735', full_name: 'Outro', date_of_birth: '01/01/2000' } });
        await prismaClient.userAuth.create({ data: { uuid: strangerAuth, user_info_uuid: strangerInfo, document: '11144477735', email: `outro-${Date.now()}@teste.com`, password: 'hash', is_active: true, is_email_verified: true } });
        const strangerToken = new AppUserJWToken().create({ uuid: { uuid: strangerAuth } } as any);
        const body = { destination_street: 'Rua A', destination_number: 10, destination_neighborhood: 'Centro', destination_city: 'Campo Grande', destination_state: 'MS', destination_cep: '79002000', destination_lat: -20.46, destination_lng: -54.61 };
        try {
            const res = await request(app).post(`/ecommerce/cart/${cartId}/quote-freight`).set('Authorization', `Bearer ${strangerToken}`).send(body);
            expect(res.status).toBe(404);
            const after = await prismaClient.cart.findUnique({ where: { uuid: cartId } });
            expect(after!.freight_amount).toBe(before!.freight_amount);
            expect(after!.destination_address_uuid).toBe(before!.destination_address_uuid);
        } finally {
            await prismaClient.userAuth.deleteMany({ where: { uuid: strangerAuth } });
            await prismaClient.userInfo.deleteMany({ where: { uuid: strangerInfo } });
        }
        const own = await request(app).post(`/ecommerce/cart/${cartId}/quote-freight`).set('Authorization', `Bearer ${userToken}`).send(body);
        expect(own.status).toBe(200);
    });

    it('entrega não é oferecida se o endereço de despacho da loja estiver incompleto', async () => {
        const cartId = await novoCarrinho();
        const config = await prismaClient.partnerConfig.findFirst({ where: { business_info_uuid: businessId } });
        const addr = await prismaClient.address.findUnique({ where: { uuid: config!.dispatch_address_uuid! } });
        const get = () => request(app).get(`/ecommerce/cart/${cartId}`).set('Authorization', `Bearer ${userToken}`);
        try {
            await prismaClient.address.update({ where: { uuid: addr!.uuid }, data: { latitude: null } });
            expect((await get()).body.deliveryAvailable).toBe(false);
        } finally {
            await prismaClient.address.update({ where: { uuid: addr!.uuid }, data: { latitude: addr!.latitude } });
        }
        expect((await get()).body.deliveryAvailable).toBe(true);
    });

    it('FREIGHT_QUOTE_TTL_MINUTES inválido volta para 15 min (cotação velha continua sendo recusada)', async () => {
        const cartId = await novoCarrinho();
        await prismaClient.cart.update({ where: { uuid: cartId }, data: { freight_quoted_at: new Date(Date.now() - 20 * 60 * 1000) } });
        process.env.FREIGHT_QUOTE_TTL_MINUTES = 'quinze';
        try {
            const res = await request(app).post('/ecommerce/cart/checkout').set('Authorization', `Bearer ${userToken}`)
                .send({ cart_uuid: cartId, payment_method_uuid: ids.benefitWallet, incoming_pin: '1234' });
            expect(res.status).toBe(409);
        } finally { delete process.env.FREIGHT_QUOTE_TTL_MINUTES; }
    });

    it('a reserva da chamada do entregador é atômica: duas reservas ao mesmo tempo, só uma vale', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        const repo = new EcommerceOrderPrismaRepository();
        const now = new Date();
        const r = await Promise.all([repo.claimCourierCall(orderId, now), repo.claimCourierCall(orderId, now), repo.claimCourierCall(orderId, now)]);
        expect(r.filter(Boolean)).toHaveLength(1);
    });

    it('prazo do preparo vencido: o cron cancela e devolve tudo, e a loja não consegue mais chamar o entregador', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { preparation_deadline: new Date(Date.now() - 60 * 1000) } });

        expect((await cron()).body.result.expiredPreparation).toBeGreaterThanOrEqual(1);
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'PREPARATION_TIMEOUT' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(status(await chamar(orderId))).toMatchObject({ status: 409 });
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('chamar o entregador depois do prazo do preparo: recusado na hora, pedido cancelado e valor devolvido', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { preparation_deadline: new Date(Date.now() - 1000) } });
        expect(status(await chamar(orderId))).toMatchObject({ status: 409 });
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'PREPARATION_TIMEOUT' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);
        expect(FakeDeliveryProvider.createCalls).toHaveLength(0);
    });

    it('cron: pedido com entregador já chamado não é cancelado pelo prazo do preparo', async () => {
        const { orderId } = await comprarEConfirmar();
        await prismaClient.ecommerceOrder.update({ where: { uuid: orderId }, data: { preparation_deadline: new Date(Date.now() - 60 * 1000) } });
        await cron();
        expect((await order(orderId))!.status).toBe('PREPARING');
    });

    it('loja cancela durante o preparo (antes de chamar o entregador): estorno total; depois de chamar, 409', async () => {
        const orderId = await comprar();
        await confirmar(orderId);
        const userBefore = (await wallet(ids.benefitWallet))!.balance;
        expect(status(await recusar(orderId))).toEqual({ status: 200, body: undefined });
        expect(await order(orderId)).toMatchObject({ status: 'CANCELED', cancel_reason: 'STORE_REJECTED' });
        expect((await wallet(ids.benefitWallet))!.balance).toBe(userBefore + TOTAL);

        const { orderId: chamado } = await comprarEConfirmar();
        expect(status(await recusar(chamado))).toMatchObject({ status: 409 });
        expect((await order(chamado))!.status).toBe('PREPARING');
    });
});
