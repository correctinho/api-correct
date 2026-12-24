import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { app } from '../../../../app';
import { CompanyAdminJWToken } from '../../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../../helpers/test-factories';
import { newDateF } from '../../../../utils/date';
import { Uuid } from '../../../../@shared/ValueObjects/uuid.vo';
import { TransactionOrderPrismaRepository } from '../../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';

/**
 * Venda no balcão (POS): o cashback da loja entra na escala certa e é pago pela loja (sai do repasse dela).
 * Antes, o percentual ia na escala errada e o cashback da loja virava ~1 centavo.
 */
describe('E2E - Venda no balcão: cashback pago pela loja', () => {
    const partnerUser = uuidV4();
    let businessId: string;
    let token: string;
    const txIds: string[] = [];
    const ids = { userInfo: uuidV4(), benefit: uuidV4(), cashbackItem: uuidV4(), benefitWallet: uuidV4(), cashbackWallet: uuidV4() };
    let correctAccountCreatedHere = false;

    beforeAll(async () => {
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.businessUser.create({
            data: { uuid: partnerUser, business_info_uuid: businessId, name: 'Balcão', user_name: 'parceiro_balcao', email: 'balcao-cashback@teste.com', password: 'hash', is_admin: true, status: 'active' },
        });
        // taxa 2,5% + 0,95% = 3,45%; cashback da loja 5%
        await prismaClient.partnerConfig.create({
            data: {
                business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [],
                admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false,
                cashback_tax: 50000, created_at: newDateF(new Date()),
            },
        });
        await prismaClient.businessAccount.create({ data: { business_info_uuid: businessId, balance: 0, status: 'active', created_at: newDateF(new Date()) } });
        if (!(await prismaClient.correctAccount.findFirst())) {
            await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: newDateF(new Date()) } });
            correctAccountCreatedHere = true;
        }
        await prismaClient.partnerConfig.update({ where: { business_info_uuid: businessId }, data: { items_uuid: [ids.benefit] } });
        await prismaClient.userInfo.create({ data: { uuid: ids.userInfo, document: '52998224725', full_name: 'Cliente Balcão', date_of_birth: '01/01/2000' } });
        for (const [uuid, name] of [[ids.benefit, 'Vale Balcão'], [ids.cashbackItem, 'Correct Balcão']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: newDateF(new Date()) } });
        }
        await prismaClient.userItem.create({ data: { uuid: ids.benefitWallet, user_info_uuid: ids.userInfo, item_uuid: ids.benefit, item_name: 'Vale Balcão', balance: 100000, status: 'active' } });
        await prismaClient.userItem.create({ data: { uuid: ids.cashbackWallet, user_info_uuid: ids.userInfo, item_uuid: ids.cashbackItem, item_name: 'Correct', balance: 0, status: 'active' } });
        token = new CompanyAdminJWToken().create({ uuid: { uuid: partnerUser }, business_info_uuid: { uuid: businessId } } as any);
    });

    afterAll(async () => {
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txIds } } });
        await prismaClient.offlineTokenHistory.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.userInfo } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.userInfo } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefit, ids.cashbackItem] } } });
        await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: businessId } });
        if (correctAccountCreatedHere) await prismaClient.correctAccount.deleteMany({});
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: businessId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: partnerUser } });
    });

    it('venda de R$ 45,00: cashback de 5% da loja (225) + 20% da taxa da plataforma (31); a loja recebe valor - taxa - cashback', async () => {
        const res = await request(app).post('/pos-transaction').set('Authorization', `Bearer ${token}`)
            .send({ original_price: 45, discount_percentage: 0, net_price: 45 });
        expect({ status: res.status, body: res.status >= 400 ? res.body : undefined }).toEqual({ status: 201, body: undefined });
        txIds.push(res.body.transaction_uuid);

        const tx = (await prismaClient.transactions.findUnique({ where: { uuid: res.body.transaction_uuid } }))!;
        expect(tx.net_price).toBe(4500);
        expect(tx.fee_amount).toBe(155);
        expect(tx.cashback).toBe(225 + 31);
        expect(tx.partner_credit_amount).toBe(4500 - 155 - 225);
        expect(tx.platform_net_fee_amount).toBe(155 - 31);
        expect(tx.partner_credit_amount + tx.platform_net_fee_amount! + tx.cashback).toBe(4500);
    });

    it('pagar e estornar no balcão: o dinheiro se divide (loja 4120, plataforma 124, cliente 256) e o estorno devolve tudo', async () => {
        const wallet = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
        const partner = async () => (await prismaClient.businessAccount.findFirst({ where: { business_info_uuid: businessId } }))!.balance;
        const platform = async () => (await prismaClient.correctAccount.findFirst())!.balance;
        const before = { user: await wallet(ids.benefitWallet), cashback: await wallet(ids.cashbackWallet), partner: await partner(), platform: await platform() };

        const created = await request(app).post('/pos-transaction').set('Authorization', `Bearer ${token}`).send({ original_price: 45, discount_percentage: 0, net_price: 45 });
        expect(created.status).toBe(201);
        const txId = created.body.transaction_uuid as string;
        txIds.push(txId);

        // pagamento pré-pago (mesma função que o fluxo do app usa depois do PIN)
        const repo = new TransactionOrderPrismaRepository();
        const entity = (await repo.find(new Uuid(txId)))!;
        entity.changeUserItemUuid(new Uuid(ids.benefitWallet));
        await repo.processSplitPrePaidPaymentTest(entity, new Uuid(ids.userInfo));

        expect(await wallet(ids.benefitWallet)).toBe(before.user - 4500);
        expect(await wallet(ids.cashbackWallet)).toBe(before.cashback + 256);
        expect(await partner()).toBe(before.partner + 4120);
        expect(await platform()).toBe(before.platform + 124);

        // estorno pelo parceiro (dentro dos 7 dias): tudo volta ao que era
        const refund = await request(app).post(`/business/sales/${txId}/cancel`).set('Authorization', `Bearer ${token}`).send({ reason: 'Teste de estorno' });
        expect({ status: refund.status, body: refund.status >= 400 ? refund.body : undefined }).toEqual({ status: 200, body: undefined });
        expect(await wallet(ids.benefitWallet)).toBe(before.user);
        expect(await wallet(ids.cashbackWallet)).toBe(before.cashback);
        expect(await partner()).toBe(before.partner);
        expect(await platform()).toBe(before.platform);
    });

    it('pagamento offline com token: cashback na escala certa, loja paga o próprio cashback, token consumido e estorno devolve tudo', async () => {
        const wallet = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
        const partner = async () => (await prismaClient.businessAccount.findFirst({ where: { business_info_uuid: businessId } }))!.balance;
        const platform = async () => (await prismaClient.correctAccount.findFirst())!.balance;
        const before = { user: await wallet(ids.benefitWallet), cashback: await wallet(ids.cashbackWallet), partner: await partner(), platform: await platform() };

        const tokenCode = `T${Math.floor(Math.random() * 99999).toString().padStart(5, '0')}`;
        const token6 = await prismaClient.offlineToken.create({
            data: {
                token_code: tokenCode, user_info_uuid: ids.userInfo, user_item_uuid: ids.benefitWallet, status: 'ACTIVE',
                expires_at: new Date(Date.now() + 60 * 60 * 1000), sequence_number: 1,
            },
        });

        const res = await request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${token}`)
            .send({ original_price: 45, discount_percentage: 0, net_price: 45, tokenCode });
        expect({ status: res.status, body: res.status >= 400 ? res.body : undefined }).toEqual({ status: res.status, body: undefined }); // sucesso (2xx)
        expect(res.status).toBeLessThan(300);
        const txId = res.body.transaction_uuid as string;
        txIds.push(txId);

        const tx = (await prismaClient.transactions.findUnique({ where: { uuid: txId } }))!;
        expect(tx).toMatchObject({ status: 'success', net_price: 4500, fee_amount: 155, cashback: 256, partner_credit_amount: 4120, platform_net_fee_amount: 124 });
        expect(tx.partner_credit_amount + tx.platform_net_fee_amount! + tx.cashback).toBe(4500);

        expect(await wallet(ids.benefitWallet)).toBe(before.user - 4500);
        expect(await wallet(ids.cashbackWallet)).toBe(before.cashback + 256);
        expect(await partner()).toBe(before.partner + 4120);
        expect(await platform()).toBe(before.platform + 124);
        expect((await prismaClient.offlineToken.findUnique({ where: { uuid: token6.uuid } }))!.status).toBe('CONSUMED');

        // o mesmo token não paga duas vezes
        const again = await request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${token}`)
            .send({ original_price: 45, discount_percentage: 0, net_price: 45, tokenCode });
        expect(again.status).toBe(403);
        expect(await wallet(ids.benefitWallet)).toBe(before.user - 4500);

        const refund = await request(app).post(`/business/sales/${txId}/cancel`).set('Authorization', `Bearer ${token}`).send({ reason: 'Teste de estorno' });
        expect({ status: refund.status, body: refund.status >= 400 ? refund.body : undefined }).toEqual({ status: 200, body: undefined });
        expect(await wallet(ids.benefitWallet)).toBe(before.user);
        expect(await wallet(ids.cashbackWallet)).toBe(before.cashback);
        expect(await partner()).toBe(before.partner);
        expect(await platform()).toBe(before.platform);
    });
});
