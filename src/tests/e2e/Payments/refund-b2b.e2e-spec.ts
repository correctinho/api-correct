import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Compra entre parceiros (B2B): a empresa compradora paga com saldo líquido e/ou com créditos a receber.
// Venda de R$ 100,00: compradora paga 10000; loja recebe 9000; plataforma 500; cashback de 500 volta para a compradora.
const now = () => new Date().toISOString();
const NET = 10000, SELLER = 9000, FEE = 500, CASHBACK = 500;

describe('E2E - Compra e estorno entre parceiros (B2B)', () => {
    type Biz = { id: string; accountId: string; userId: string; token: string };
    let seller: Biz; let payer: Biz;
    let correctAccountId: string; let correctCreatedHere = false;
    const chargeIds: string[] = [];

    async function business(name: string): Promise<Biz> {
        const info = await createTestBusinessInfo({ status: 'active' });
        const accountId = (await prismaClient.businessAccount.create({ data: { business_info_uuid: info.uuid, balance: 0, status: 'active', created_at: now() } as any })).uuid;
        const userId = uuidV4();
        await prismaClient.businessUser.create({ data: { uuid: userId, business_info_uuid: info.uuid, name, user_name: `${name}_${userId.slice(0, 8)}`, email: `${name}-${userId}@t.com`, password: 'hash', is_admin: true, permissions: ['all'], status: 'active', created_at: now() } as any });
        return { id: info.uuid, accountId, userId, token: new CompanyAdminJWToken().create({ uuid: { uuid: userId }, business_info_uuid: { uuid: info.uuid } } as any) };
    }
    const liquid = async (b: Biz) => (await prismaClient.businessAccount.findUnique({ where: { uuid: b.accountId } }))!.balance;
    const pendingCredits = async (b: Biz) =>
        (await prismaClient.partnerCredit.findMany({ where: { business_account_uuid: b.accountId, status: 'PENDING' } })).reduce((s, c) => s + c.balance, 0);
    const correct = async () => (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountId } }))!.balance;
    const state = async () => ({ payerLiquid: await liquid(payer), payerCredits: await pendingCredits(payer), sellerLiquid: await liquid(seller), sellerCredits: await pendingCredits(seller), correct: await correct() });
    const claims = (s: Awaited<ReturnType<typeof state>>) => s.payerLiquid + s.payerCredits + s.sellerLiquid + s.sellerCredits + s.correct;

    async function setup(payerLiquid: number, payerCredits: number[]) {
        await prismaClient.partnerCreditSpend.deleteMany({});
        await prismaClient.partnerCredit.deleteMany({ where: { business_account_uuid: { in: [seller.accountId, payer.accountId] } } });
        await prismaClient.businessAccount.update({ where: { uuid: payer.accountId }, data: { balance: payerLiquid } });
        await prismaClient.businessAccount.update({ where: { uuid: seller.accountId }, data: { balance: 0 } });
        for (const balance of payerCredits) {
            await prismaClient.partnerCredit.create({ data: { business_account_uuid: payer.accountId, original_transaction_uuid: uuidV4(), balance, spent_amount: 0, status: 'PENDING', availability_date: new Date(Date.now() + 10 * 86_400_000) } as any });
        }
        const uuid = uuidV4();
        chargeIds.push(uuid);
        await prismaClient.transactions.create({
            data: { uuid, favored_business_info_uuid: seller.id, original_price: NET, net_price: NET, discount_percentage: 0, fee_percentage: 50000, fee_amount: FEE, platform_net_fee_amount: FEE, partner_credit_amount: SELLER, cashback: CASHBACK, status: 'pending', transaction_type: 'POS_PAYMENT', created_at: now(), updated_at: now() } as any,
        });
        return uuid;
    }
    const pay = (tx: string) => request(app).post('/pos-transaction/business/processing').set('Authorization', `Bearer ${payer.token}`).send({ transactionId: tx });
    const refund = (tx: string) => request(app).post(`/business/sales/${tx}/cancel`).set('Authorization', `Bearer ${seller.token}`).send({ reason: 'teste B2B' });

    beforeAll(async () => {
        seller = await business('vendedora');
        payer = await business('compradora');
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountId = ca.uuid;
        else { correctCreatedHere = true; correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any })).uuid; }
    });

    afterAll(async () => {
        await prismaClient.partnerCreditSpend.deleteMany({});
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: { in: [seller.accountId, payer.accountId] } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: chargeIds } } });
        await prismaClient.partnerCredit.deleteMany({ where: { business_account_uuid: { in: [seller.accountId, payer.accountId] } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: chargeIds } } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [seller.userId, payer.userId] } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: { in: [seller.accountId, payer.accountId] } } });
        if (correctCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    describe('pagamento', () => {
        it('pago só com saldo líquido: o dinheiro fecha (compradora -10000 +cashback, loja +9000, plataforma +500)', async () => {
            const tx = await setup(100_000, []);
            const before = await state();
            expect((await pay(tx)).status).toBe(200);
            const after = await state();
            expect(after.payerLiquid - before.payerLiquid).toBe(-NET + CASHBACK);
            expect(after.sellerLiquid - before.sellerLiquid).toBe(SELLER);
            expect(after.correct - before.correct).toBe(FEE);
            expect(claims(after)).toBe(claims(before));
        });

        it('pago só com créditos a receber: a loja ganha um crédito, não saldo; o dinheiro fecha', async () => {
            const tx = await setup(0, [NET]);
            const before = await state();
            expect((await pay(tx)).status).toBe(200);
            const after = await state();
            expect(after.payerCredits).toBe(0);
            expect(after.sellerCredits).toBe(SELLER);
            expect(after.sellerLiquid).toBe(0);
            expect(claims(after)).toBe(claims(before));
        });

        it('a mesma cobrança paga 2 vezes ao mesmo tempo: cobra uma vez só', async () => {
            const tx = await setup(100_000, []);
            const before = await state();
            const results = await Promise.all([pay(tx), pay(tx)]);
            expect(results.filter((r) => r.status === 200)).toHaveLength(1);
            const after = await state();
            expect(after.payerLiquid - before.payerLiquid).toBe(-NET + CASHBACK);
            expect(after.sellerLiquid - before.sellerLiquid).toBe(SELLER);
            expect(after.correct - before.correct).toBe(FEE);
        });

        it('duas cobranças diferentes pagas ao mesmo tempo com saldo para uma só: a segunda é recusada', async () => {
            const a = await setup(12_000, []);
            const b = uuidV4(); chargeIds.push(b);
            await prismaClient.transactions.create({ data: { uuid: b, favored_business_info_uuid: seller.id, original_price: NET, net_price: NET, discount_percentage: 0, fee_percentage: 50000, fee_amount: FEE, platform_net_fee_amount: FEE, partner_credit_amount: SELLER, cashback: CASHBACK, status: 'pending', transaction_type: 'POS_PAYMENT', created_at: now(), updated_at: now() } as any });
            const results = await Promise.all([pay(a), pay(b)]);
            expect(results.filter((r) => r.status === 200)).toHaveLength(1);
            expect(await liquid(payer)).toBeGreaterThanOrEqual(0);
            expect(await liquid(seller)).toBe(SELLER);
        });
    });

    describe('estorno pela loja vendedora', () => {
        it('pago com saldo líquido: tudo volta ao que era antes da venda', async () => {
            const tx = await setup(100_000, []);
            const before = await state();
            await pay(tx);
            const res = await refund(tx);
            expect(res.status).toBe(200);
            expect(await state()).toEqual(before);
            expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('cancelled');
        });

        it('pago só com créditos: a compradora recebe os créditos de volta, perde o cashback; a loja fica sem nada', async () => {
            const tx = await setup(0, [NET]);
            const before = await state();
            await pay(tx);
            expect((await refund(tx)).status).toBe(200);
            const after = await state();
            expect(after.sellerCredits).toBe(0);
            expect(after.sellerLiquid).toBe(0);
            expect(after.correct).toBe(before.correct);
            expect(after.payerLiquid + after.payerCredits).toBe(before.payerLiquid + before.payerCredits); // cashback devolvido: nada a mais
            expect(after.payerCredits).toBe(NET); // créditos restaurados, não convertidos em dinheiro sacável
            expect(claims(after)).toBe(claims(before));
        });

        it('pago com créditos E saldo líquido: a loja não fica com a parte que recebeu em saldo', async () => {
            const tx = await setup(100_000, [4000]);
            const before = await state();
            await pay(tx);
            expect((await refund(tx)).status).toBe(200);
            const after = await state();
            expect(after.sellerLiquid).toBe(0);
            expect(after.sellerCredits).toBe(0);
            expect(after.payerCredits).toBe(4000);
            expect(after.payerLiquid).toBe(100_000);
            expect(after).toEqual(before);
        });

        it('pago com 2 créditos da compradora: os 2 créditos da loja são cancelados, nenhum sobra para ser liberado depois', async () => {
            const tx = await setup(100_000, [3000, 3000]);
            const before = await state();
            await pay(tx);
            expect((await refund(tx)).status).toBe(200);
            const left = await prismaClient.partnerCredit.findMany({ where: { business_account_uuid: seller.accountId, status: 'PENDING' } });
            expect(left).toHaveLength(0);
            const after = await state();
            expect(after.sellerLiquid).toBe(0);
            expect(after.payerCredits).toBe(6000);
            expect(after).toEqual(before);
        });

        it('um crédito da compradora já liberado (virou saldo) antes do estorno: ela recebe essa parte em saldo, sem criar dinheiro', async () => {
            const tx = await setup(0, [NET]);
            const before = await state();
            await pay(tx);
            await prismaClient.partnerCredit.updateMany({ where: { business_account_uuid: payer.accountId }, data: { status: 'SETTLED', balance: 0 } });
            expect((await refund(tx)).status).toBe(200);
            const after = await state();
            // o crédito já tinha sido liquidado: o valor volta como saldo; o cashback sai
            expect(after.payerLiquid).toBe(NET);
            expect(after.payerCredits).toBe(0);
            expect(after.sellerLiquid).toBe(0);
            expect(after.sellerCredits).toBe(0);
            expect(after.correct).toBe(before.correct);
        });

        it('estorno duplicado ao mesmo tempo: só um é executado', async () => {
            const tx = await setup(100_000, []);
            const before = await state();
            await pay(tx);
            const results = await Promise.all([refund(tx), refund(tx)]);
            expect(results.filter((r) => r.status === 200)).toHaveLength(1);
            expect(await state()).toEqual(before);
        });

        it('loja sem saldo para devolver: recusa e nada muda', async () => {
            const tx = await setup(100_000, []);
            await pay(tx);
            await prismaClient.businessAccount.update({ where: { uuid: seller.accountId }, data: { balance: 100 } });
            const mid = await state();
            const res = await refund(tx);
            expect(res.status).toBe(400);
            expect(await state()).toEqual(mid);
            expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('success');
        });

        it('outra empresa não estorna a venda (403)', async () => {
            const tx = await setup(100_000, []);
            await pay(tx);
            const res = await request(app).post(`/business/sales/${tx}/cancel`).set('Authorization', `Bearer ${payer.token}`).send({ reason: 'x' });
            expect(res.status).toBe(403);
        });
    });
});
