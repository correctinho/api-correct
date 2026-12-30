import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import redisClient from '../../../infra/redis/redis.client';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { ExpireSubscriptionsJob } from '../../../modules/CronJobs/Subscriptions/ExpireSubscriptionsJob';
import { SubscriptionPrismaRepository } from '../../../modules/Payments/SubscriptionsPlans/repositories/implementations/subscription.prisma.repository';
import { AppUserItemPrismaRepository } from '../../../modules/AppUser/AppUserManagement/repositories/implementations-user-item/app-user-item-prisma.repository';

// Assinaturas (compra com saldo Correct, Pix e cancelamento). Valores em centavos.
const now = () => new Date().toISOString();
const DAY = 86_400_000;

describe('E2E - Assinaturas: dinheiro, duplicidade, Pix, cancelamento e expiração', () => {
    const hub = process.env.CORRECT_ITEM_UUID as string;
    const adminWallet = process.env.CORRECT_ADMIN_WALLET_UUID as string;
    const ids = {
        user: uuidV4(), userAuth: uuidV4(), other: uuidV4(), otherAuth: uuidV4(), wallet: uuidV4(),
        benefitA: uuidV4(), benefitB: uuidV4(), planMonthly: uuidV4(), planB: uuidV4(), planYearly: uuidV4(),
        terms: uuidV4(),
    };
    let jwt: string;
    let otherJwt: string;
    let hubCreatedHere = false;
    let adminCreatedHere = false;
    const createdSubs: string[] = [];
    const createdTxs: string[] = [];

    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
    const hire = (plan: string, pin = '1234', token = jwt) =>
        request(app).post('/user-subscription/correct-balance').set(auth(token))
            .send({ subscription_plan_uuid: plan, accepted_terms_version_uuid: ids.terms, transaction_pin: pin });
    const walletBalance = async () => (await prismaClient.userItem.findUnique({ where: { uuid: ids.wallet } }))!.balance;
    const adminBalance = async () => (await prismaClient.correctAccount.findUnique({ where: { uuid: adminWallet } }))!.balance;
    const setWallet = (balance: number) => prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance } });
    const subsOf = (plan: string) => prismaClient.subscription.findMany({ where: { user_info_uuid: ids.user, subscription_plan_uuid: plan } });
    const clearLocks = async () => { await redisClient.del(`pin_attempts:transaction:${ids.user}`); };

    async function cleanSubscriptions() {
        const subs = await prismaClient.subscription.findMany({ where: { user_info_uuid: { in: [ids.user, ids.other] } }, select: { uuid: true } });
        const subIds = subs.map((s) => s.uuid);
        const txs = await prismaClient.transactions.findMany({ where: { OR: [{ subscription_uuid: { in: subIds } }, { uuid: { in: createdTxs } }] }, select: { uuid: true } });
        const txIds = txs.map((t) => t.uuid);
        await prismaClient.termAcceptance.deleteMany({ where: { transaction_uuid: { in: txIds } } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txIds } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txIds } } });
        await prismaClient.subscription.deleteMany({ where: { uuid: { in: subIds } } });
        const items = await prismaClient.userItem.findMany({ where: { user_info_uuid: { in: [ids.user, ids.other] }, item_uuid: { in: [ids.benefitA, ids.benefitB] } }, select: { uuid: true } });
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: items.map((i) => i.uuid) } } });
        await prismaClient.userItem.deleteMany({ where: { uuid: { in: items.map((i) => i.uuid) } } });
    }

    beforeAll(async () => {
        expect(hub).toBeTruthy();
        expect(adminWallet).toBeTruthy();
        if (!(await prismaClient.item.findUnique({ where: { uuid: hub } }))) {
            hubCreatedHere = true;
            await prismaClient.item.create({ data: { uuid: hub, name: 'Correct', description: 'Correct', item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        }
        if (!(await prismaClient.correctAccount.findUnique({ where: { uuid: adminWallet } }))) {
            adminCreatedHere = true;
            await prismaClient.correctAccount.create({ data: { uuid: adminWallet, balance: 0, status: 'active', created_at: now() } as any });
        }
        for (const [uuid, name] of [[ids.benefitA, 'Saúde A'], [ids.benefitB, 'Saúde B']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        }
        const plan = (uuid: string, item: string, name: string, price: number, period: string) =>
            prismaClient.subscriptionPlan.create({ data: { uuid, item_uuid: item, name, price, billing_period: period, payer_type: 'USER', is_active: true } as any });
        await plan(ids.planMonthly, ids.benefitA, 'Plano mensal', 1000, 'MONTHLY');
        await plan(ids.planB, ids.benefitB, 'Plano B', 1000, 'MONTHLY');
        await plan(ids.planYearly, ids.benefitA, 'Plano anual', 10000, 'YEARLY');
        await prismaClient.termsOfService.create({ data: { uuid: ids.terms, version: 'v-test', type: 'B2C_APP_USER_EULA', content: 'termos', is_active: true } as any });

        const pin = await bcrypt.hash('1234', 4);
        for (const [info, auth, doc] of [[ids.user, ids.userAuth, '52998224725'], [ids.other, ids.otherAuth, '11144477735']]) {
            await prismaClient.userInfo.create({ data: { uuid: info, document: doc, full_name: 'Assinante', date_of_birth: '01/01/1990', email: `s-${info}@t.com`, status: 'active', created_at: now() } as any });
            await prismaClient.userAuth.create({ data: { uuid: auth, user_info_uuid: info, document: doc, email: `s-${info}@t.com`, password: 'hash', transaction_pin: pin, is_active: true, is_email_verified: true } as any });
        }
        await prismaClient.userItem.create({ data: { uuid: ids.wallet, user_info_uuid: ids.user, item_uuid: hub, item_name: 'Correct', balance: 100_000, status: 'active', created_at: now() } as any });
        jwt = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);
        otherJwt = new AppUserJWToken().create({ uuid: { uuid: ids.otherAuth } } as any);
    });

    beforeEach(async () => {
        await clearLocks();
        await cleanSubscriptions();
        await setWallet(100_000);
    });

    afterAll(async () => {
        await clearLocks();
        await cleanSubscriptions();
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: ids.wallet } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: { in: [ids.user, ids.other] } } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: { in: [ids.userAuth, ids.otherAuth] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.user, ids.other] } } });
        await prismaClient.subscriptionPlan.deleteMany({ where: { uuid: { in: [ids.planMonthly, ids.planB, ids.planYearly] } } });
        await prismaClient.termsOfService.deleteMany({ where: { uuid: ids.terms } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefitA, ids.benefitB] } } });
        if (adminCreatedHere) {
            await prismaClient.correctAccountHistory.deleteMany({ where: { correct_account_uuid: adminWallet } });
            await prismaClient.correctAccount.deleteMany({ where: { uuid: adminWallet } });
        }
        if (hubCreatedHere) await prismaClient.item.deleteMany({ where: { uuid: hub } });
    });

    describe('Compra com saldo Correct', () => {
        it('compra normal: debita o preço uma vez, credita a Correct, ativa assinatura e benefício', async () => {
            const adminBefore = await adminBalance();
            const res = await hire(ids.planMonthly);
            expect(res.status).toBe(201);
            expect(await walletBalance()).toBe(100_000 - 1000);
            expect((await adminBalance()) - adminBefore).toBe(1000);
            const [sub] = await subsOf(ids.planMonthly);
            expect(sub.status).toBe('ACTIVE');
            expect(sub.end_date!.getTime()).toBeGreaterThan(Date.now() + 25 * DAY);
            const item = await prismaClient.userItem.findUnique({ where: { uuid: sub.user_item_uuid! } });
            expect(item!.status).toBe('active');
            const tx = await prismaClient.transactions.findFirst({ where: { subscription_uuid: sub.uuid } });
            expect(tx!.status).toBe('success');
            expect(tx!.net_price).toBe(1000);
            expect(await prismaClient.userItemHistory.count({ where: { related_transaction_uuid: tx!.uuid } })).toBe(1);
            expect(await prismaClient.correctAccountHistory.count({ where: { related_transaction_uuid: tx!.uuid } })).toBe(1);
            expect(await prismaClient.termAcceptance.count({ where: { transaction_uuid: tx!.uuid } })).toBe(1);
        });

        it('plano anual: a assinatura vale cerca de 1 ano', async () => {
            expect((await hire(ids.planYearly)).status).toBe(201);
            const [sub] = await subsOf(ids.planYearly);
            expect(sub.end_date!.getTime()).toBeGreaterThan(Date.now() + 360 * DAY);
        });

        it('saldo insuficiente: 402 e nada se move', async () => {
            await setWallet(500);
            const adminBefore = await adminBalance();
            const res = await hire(ids.planMonthly);
            expect(res.status).toBe(402);
            expect(await walletBalance()).toBe(500);
            expect(await adminBalance()).toBe(adminBefore);
            expect(await subsOf(ids.planMonthly)).toHaveLength(0);
        });

        it('já tem assinatura ativa do plano: 409, sem nova cobrança', async () => {
            expect((await hire(ids.planMonthly)).status).toBe(201);
            const before = await walletBalance();
            expect((await hire(ids.planMonthly)).status).toBe(409);
            expect(await walletBalance()).toBe(before);
        });

        it('PIN errado: recusa e nada se move', async () => {
            const res = await hire(ids.planMonthly, '0000');
            expect(res.status).toBe(401);
            expect(await walletBalance()).toBe(100_000);
            expect(await subsOf(ids.planMonthly)).toHaveLength(0);
        });

        it('3 toques simultâneos no MESMO plano: cobra uma vez e cria uma assinatura só', async () => {
            const adminBefore = await adminBalance();
            const results = await Promise.all([hire(ids.planMonthly), hire(ids.planMonthly), hire(ids.planMonthly)]);
            expect(results.filter((r) => r.status === 201)).toHaveLength(1);
            expect(await walletBalance()).toBe(100_000 - 1000);
            expect((await adminBalance()) - adminBefore).toBe(1000);
            expect(await subsOf(ids.planMonthly)).toHaveLength(1);
            expect(await prismaClient.transactions.count({ where: { subscription_uuid: (await subsOf(ids.planMonthly))[0].uuid } })).toBe(1);
        });

        it('2 planos diferentes ao mesmo tempo, saldo para só um: o saldo nunca fica negativo e o dinheiro fecha', async () => {
            await setWallet(1500);
            const adminBefore = await adminBalance();
            const results = await Promise.all([hire(ids.planMonthly), hire(ids.planB)]);
            expect(results.filter((r) => r.status === 201)).toHaveLength(1);
            const final = await walletBalance();
            expect(final).toBe(500);
            expect((await adminBalance()) - adminBefore).toBe(1000);
            expect(1500 - final).toBe((await adminBalance()) - adminBefore); // o que saiu do usuário entrou na Correct
        });

        it('várias compras simultâneas de planos diferentes com saldo para todas: dinheiro conservado', async () => {
            await setWallet(5000);
            const adminBefore = await adminBalance();
            const results = await Promise.all([hire(ids.planMonthly), hire(ids.planB)]);
            expect(results.every((r) => r.status === 201)).toBe(true);
            expect(await walletBalance()).toBe(3000);
            expect((await adminBalance()) - adminBefore).toBe(2000);
        });
    });

    describe('Pagamento da assinatura por Pix (webhook)', () => {
        async function pendingPixSubscription(planUuid: string, priceCents: number, period: 'MONTHLY' | 'YEARLY' = 'MONTHLY') {
            const itemUuid = uuidV4();
            const subUuid = uuidV4();
            const txUuid = uuidV4();
            const txid = `sub${uuidV4().replace(/-/g, '')}`;
            const planItem = period === 'YEARLY' ? ids.benefitA : ids.benefitA;
            await prismaClient.userItem.create({ data: { uuid: itemUuid, user_info_uuid: ids.user, item_uuid: planItem, item_name: 'Saúde A', balance: 0, status: 'blocked', created_at: now() } as any });
            const next = new Date(Date.now() + (period === 'YEARLY' ? 365 : 30) * DAY);
            await prismaClient.subscription.create({
                data: { uuid: subUuid, subscription_plan_uuid: planUuid, user_info_uuid: ids.user, user_item_uuid: itemUuid, status: 'PENDING_PAYMENT', start_date: new Date(), next_billing_date: next } as any,
            });
            await prismaClient.transactions.create({
                data: {
                    uuid: txUuid, favored_user_uuid: ids.user, user_item_uuid: itemUuid, subscription_uuid: subUuid, original_price: priceCents, net_price: priceCents,
                    partner_credit_amount: 0, status: 'pending', transaction_type: 'SUBSCRIPTION_PAYMENT', provider_tx_id: txid,
                    created_at: now(), updated_at: now(),
                } as any,
            });
            createdTxs.push(txUuid);
            return { itemUuid, subUuid, txUuid, txid };
        }
        const webhook = (txid: string, valor: string) =>
            request(app).post('/webhooks/sicredi-pix').send({ pix: [{ endToEndId: `E${uuidV4().replace(/-/g, '')}`, txid, valor, horario: now() }] });

        it('Pix pago: ativa assinatura e benefício, e a assinatura passa a ter data de término', async () => {
            const p = await pendingPixSubscription(ids.planMonthly, 1000);
            await webhook(p.txid, '10.00');
            const sub = await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } });
            expect(sub!.status).toBe('ACTIVE');
            expect(sub!.end_date).toBeTruthy(); // sem data de término a assinatura nunca expira
            expect(sub!.end_date!.getTime()).toBeGreaterThan(Date.now() + 25 * DAY);
            expect((await prismaClient.userItem.findUnique({ where: { uuid: p.itemUuid } }))!.status).toBe('active');
            expect((await prismaClient.transactions.findUnique({ where: { uuid: p.txUuid } }))!.status).toBe('success');
        });

        it('plano anual pago por Pix vale cerca de 1 ano (e não 30 dias)', async () => {
            const p = await pendingPixSubscription(ids.planYearly, 10000, 'YEARLY');
            await webhook(p.txid, '100.00');
            const sub = await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } });
            expect(sub!.status).toBe('ACTIVE');
            expect(sub!.end_date!.getTime()).toBeGreaterThan(Date.now() + 360 * DAY);
        });

        it('valor diferente do cobrado: não ativa nada', async () => {
            const p = await pendingPixSubscription(ids.planMonthly, 1000);
            await webhook(p.txid, '1.00');
            expect((await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } }))!.status).toBe('PENDING_PAYMENT');
            expect((await prismaClient.userItem.findUnique({ where: { uuid: p.itemUuid } }))!.status).toBe('blocked');
            expect((await prismaClient.transactions.findUnique({ where: { uuid: p.txUuid } }))!.status).toBe('pending');
        });

        it('o mesmo aviso chegando 3 vezes ao mesmo tempo ativa uma vez só (datas iguais, um registro)', async () => {
            const p = await pendingPixSubscription(ids.planMonthly, 1000);
            await Promise.allSettled([webhook(p.txid, '10.00'), webhook(p.txid, '10.00'), webhook(p.txid, '10.00')]);
            const sub = await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } });
            expect(sub!.status).toBe('ACTIVE');
            expect(await prismaClient.subscription.count({ where: { user_info_uuid: ids.user, subscription_plan_uuid: ids.planMonthly } })).toBe(1);
            expect((await prismaClient.transactions.findUnique({ where: { uuid: p.txUuid } }))!.status).toBe('success');
        });

        it('reenvio do aviso depois de pago não renova a assinatura', async () => {
            const p = await pendingPixSubscription(ids.planMonthly, 1000);
            await webhook(p.txid, '10.00');
            const first = await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } });
            await webhook(p.txid, '10.00');
            const second = await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } });
            expect(second!.end_date!.getTime()).toBe(first!.end_date!.getTime());
        });

        it('assinatura paga por Pix expira pela rotina diária quando passa a data de término', async () => {
            const p = await pendingPixSubscription(ids.planMonthly, 1000);
            await webhook(p.txid, '10.00');
            await prismaClient.subscription.update({ where: { uuid: p.subUuid }, data: { end_date: new Date(Date.now() - DAY) } });
            await new ExpireSubscriptionsJob(new SubscriptionPrismaRepository(), new AppUserItemPrismaRepository()).execute();
            expect((await prismaClient.subscription.findUnique({ where: { uuid: p.subUuid } }))!.status).toBe('EXPIRED');
            expect((await prismaClient.userItem.findUnique({ where: { uuid: p.itemUuid } }))!.status).toBe('blocked');
        });
    });

    describe('Cancelamento', () => {
        const cancel = (sub: string, token = jwt) => request(app).post('/user-subscription/cancel').set(auth(token)).send({ subscriptionUuid: sub });

        it('dono cancela: assinatura CANCELED e benefício TO_BE_CANCELLED até o fim do ciclo, sem estorno', async () => {
            await hire(ids.planMonthly);
            const [sub] = await subsOf(ids.planMonthly);
            const before = await walletBalance();
            const res = await cancel(sub.uuid);
            expect(res.status).toBe(200);
            expect((await prismaClient.subscription.findUnique({ where: { uuid: sub.uuid } }))!.status).toBe('CANCELED');
            expect((await prismaClient.userItem.findUnique({ where: { uuid: sub.user_item_uuid! } }))!.status).toBe('to_be_cancelled');
            expect(await walletBalance()).toBe(before);
        });

        it('assinatura de outro usuário: 403 e nada muda', async () => {
            await hire(ids.planMonthly);
            const [sub] = await subsOf(ids.planMonthly);
            expect((await cancel(sub.uuid, otherJwt)).status).toBe(403);
            expect((await prismaClient.subscription.findUnique({ where: { uuid: sub.uuid } }))!.status).toBe('ACTIVE');
        });

        it('assinatura já cancelada ou expirada não pode ser cancelada de novo (não mexe no benefício)', async () => {
            await hire(ids.planMonthly);
            const [sub] = await subsOf(ids.planMonthly);
            expect((await cancel(sub.uuid)).status).toBe(200);
            await prismaClient.userItem.update({ where: { uuid: sub.user_item_uuid! }, data: { status: 'cancelled' } });
            const again = await cancel(sub.uuid);
            expect(again.status).toBe(409);
            expect((await prismaClient.userItem.findUnique({ where: { uuid: sub.user_item_uuid! } }))!.status).toBe('cancelled');
        });

        it('dois cancelamentos simultâneos: um passa, o outro é recusado', async () => {
            await hire(ids.planMonthly);
            const [sub] = await subsOf(ids.planMonthly);
            const results = await Promise.all([cancel(sub.uuid), cancel(sub.uuid)]);
            expect(results.filter((r) => r.status === 200)).toHaveLength(1);
            expect(results.filter((r) => r.status === 409)).toHaveLength(1);
        });
    });
});
