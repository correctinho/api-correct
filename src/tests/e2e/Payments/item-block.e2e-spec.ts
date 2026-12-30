import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import redisClient from '../../../infra/redis/redis.client';
import { app } from '../../../app';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Bloqueio e cancelamento de benefício pelo empregador: o saldo não pode ser mexido e o cartão não pode gastar.
const now = () => new Date().toISOString();
const START = 1_000_000;

describe('E2E - Empregador bloqueia/cancela benefício', () => {
    const hub = process.env.CORRECT_ITEM_UUID as string;
    const ids = {
        user: uuidV4(), userAuth: uuidV4(), storeUser: uuidV4(), employerUser: uuidV4(), otherEmployerUser: uuidV4(),
        benefitPre: uuidV4(), benefitPos: uuidV4(), wallet: uuidV4(), walletPos: uuidV4(), hubWallet: uuidV4(),
    };
    let storeId: string; let employerId: string; let otherEmployerId: string;
    let storeAccountId: string; let correctAccountId: string; let correctCreatedHere = false; let hubCreatedHere = false;
    let storeToken: string; let employerToken: string; let otherEmployerToken: string; let userJwt: string;
    let seq = 0;

    const balance = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
    const statusOf = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.status;
    const setItem = (uuid: string, data: any) => prismaClient.userItem.update({ where: { uuid }, data });
    const block = (uuid: string, body: any = {}, token = employerToken) =>
        request(app).patch('/user-item/employer').set('Authorization', `Bearer ${token}`).send({ user_item_uuid: uuid, ...body });
    async function newToken(item = ids.wallet) {
        const code = `B${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        await prismaClient.offlineToken.create({
            data: { uuid: uuidV4(), token_code: code, user_info_uuid: ids.user, user_item_uuid: item, status: 'ACTIVE', expires_at: new Date(Date.now() + 3600_000), sequence_number: (seq = (seq % 5) + 1) } as any,
        });
        return code;
    }
    const pay = (code: string, price = 1000) =>
        request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${storeToken}`)
            .send({ original_price: price, discount_percentage: 0, net_price: price, tokenCode: code });
    const toHub = (origin: string, amountInCents = 1000) =>
        request(app).post('/tei/transfer/internal').set('Authorization', `Bearer ${userJwt}`)
            .send({ originUserItemUuid: origin, destinationUserItemUuid: ids.hubWallet, amountInCents, incoming_pin: '1234' });

    async function company(token: string, userId: string, businessId: string, name: string) {
        await prismaClient.businessUser.create({
            data: { uuid: userId, business_info_uuid: businessId, name, user_name: `${name}_${userId.slice(0, 8)}`, email: `${name}-${userId}@t.com`, password: 'hash', is_admin: true, permissions: ['all'], status: 'active', created_at: now() } as any,
        });
    }

    beforeAll(async () => {
        storeId = (await createTestBusinessInfo({ status: 'active' })).uuid;
        employerId = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador' })).uuid;
        otherEmployerId = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador' })).uuid;
        storeAccountId = (await prismaClient.businessAccount.create({ data: { business_info_uuid: storeId, balance: 0, status: 'active', created_at: now() } as any })).uuid;
        await company('', ids.storeUser, storeId, 'caixa');
        await company('', ids.employerUser, employerId, 'rh');
        await company('', ids.otherEmployerUser, otherEmployerId, 'outrorh');
        await prismaClient.partnerConfig.create({
            data: { business_info_uuid: storeId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefitPre], admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false, cashback_tax: 50000, created_at: now() } as any,
        });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountId = ca.uuid;
        else { correctCreatedHere = true; correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any })).uuid; }
        if (!(await prismaClient.item.findUnique({ where: { uuid: hub } }))) {
            hubCreatedHere = true;
            await prismaClient.item.create({ data: { uuid: hub, name: 'Correct', description: 'Correct', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        }
        await prismaClient.item.create({ data: { uuid: ids.benefitPre, name: 'Vale Pré', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        await prismaClient.item.create({ data: { uuid: ids.benefitPos, name: 'Vale Pós', description: 'x', item_type: 'programa', item_category: 'pos_pago', created_at: now() } as any });
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Funcionário', date_of_birth: '01/01/1990', email: `f-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        await prismaClient.userAuth.create({ data: { uuid: ids.userAuth, user_info_uuid: ids.user, document: '52998224725', email: `f-${ids.user}@t.com`, password: 'hash', transaction_pin: await bcrypt.hash('1234', 4), is_active: true, is_email_verified: true } as any });
        const ui = (uuid: string, item: string, name: string, bal: number, business: string | null) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: ids.user, item_uuid: item, item_name: name, balance: bal, status: 'active', business_info_uuid: business, created_at: now() } as any });
        await ui(ids.wallet, ids.benefitPre, 'Vale Pré', START, employerId);
        await ui(ids.walletPos, ids.benefitPos, 'Vale Pós', START, employerId);
        await ui(ids.hubWallet, hub, 'Correct', 0, null);
        storeToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.storeUser }, business_info_uuid: { uuid: storeId } } as any);
        employerToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.employerUser }, business_info_uuid: { uuid: employerId } } as any);
        otherEmployerToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.otherEmployerUser }, business_info_uuid: { uuid: otherEmployerId } } as any);
        userJwt = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);
    });

    beforeEach(async () => {
        await redisClient.del(`pin_attempts:transaction:${ids.user}`);
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.user } });
        for (const w of [ids.wallet, ids.walletPos]) {
            await setItem(w, { balance: START, status: 'active', blocked_at: null, block_reason: null, cancelled_at: null, cancel_reason: null, cancelling_request_at: null });
        }
        await setItem(ids.hubWallet, { balance: 0 });
    });

    afterAll(async () => {
        await redisClient.del(`pin_attempts:transaction:${ids.user}`);
        const txs = (await prismaClient.transactions.findMany({ where: { OR: [{ favored_business_info_uuid: storeId }, { user_item_uuid: { in: [ids.wallet, ids.walletPos, ids.hubWallet] } }] }, select: { uuid: true } })).map((t) => t.uuid);
        await prismaClient.offlineTokenHistory.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItemHistory.deleteMany({ where: { OR: [{ related_transaction_uuid: { in: txs } }, { user_item_uuid: { in: [ids.wallet, ids.walletPos, ids.hubWallet] } }] } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: storeAccountId } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: storeId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [ids.storeUser, ids.employerUser, ids.otherEmployerUser] } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: storeAccountId } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefitPre, ids.benefitPos] } } });
        if (hubCreatedHere) await prismaClient.item.deleteMany({ where: { uuid: hub } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: ids.userAuth } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        if (correctCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    it('antes do bloqueio o benefício paga normalmente (controle do teste)', async () => {
        const res = await pay(await newToken());
        expect(res.status).toBe(200);
        expect(await balance(ids.wallet)).toBeLessThan(START);
    });

    describe('bloqueio', () => {
        it('bloqueia, mantém o saldo e registra motivo', async () => {
            const res = await block(ids.wallet, { status: 'blocked', block_reason: 'Atestado' });
            expect(res.status).toBe(200);
            const item = await prismaClient.userItem.findUnique({ where: { uuid: ids.wallet } });
            expect(item!.status).toBe('blocked');
            expect(item!.balance).toBe(START);
            expect(item!.block_reason).toBe('Atestado');
            expect(item!.blocked_at).toBeTruthy();
        });

        it('item bloqueado não paga no balcão e o saldo não muda', async () => {
            await block(ids.wallet, { status: 'blocked' });
            const res = await pay(await newToken());
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(res.status).toBeLessThan(500);
            expect(await balance(ids.wallet)).toBe(START);
        });

        it('item bloqueado não pode ser esvaziado para a carteira Correct', async () => {
            await block(ids.wallet, { status: 'blocked' });
            const res = await toHub(ids.wallet);
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(await balance(ids.wallet)).toBe(START);
            expect(await balance(ids.hubWallet)).toBe(0);
        });
    });

    describe('cancelamento', () => {
        it('pós-pago: cancela na hora e não paga nem transfere mais', async () => {
            const res = await block(ids.walletPos, { status: 'cancelled', cancel_reason: 'Desligado' });
            expect(res.status).toBe(200);
            expect(await statusOf(ids.walletPos)).toBe('cancelled');
            expect((await prismaClient.userItem.findUnique({ where: { uuid: ids.walletPos } }))!.cancelled_at).toBeTruthy();
            const t = await toHub(ids.walletPos);
            expect(t.status).toBeGreaterThanOrEqual(400);
            expect(await balance(ids.hubWallet)).toBe(0);
        });

        it('item já cancelado não gasta (pagamento no balcão recusado)', async () => {
            await setItem(ids.wallet, { status: 'cancelled' });
            const res = await pay(await newToken());
            expect(res.status).toBeGreaterThanOrEqual(400);
            expect(res.status).toBeLessThan(500);
            expect(await balance(ids.wallet)).toBe(START);
        });

        it('pré-pago com saldo: fica "a cancelar" e o funcionário ainda usa o saldo restante', async () => {
            const res = await block(ids.wallet, { status: 'cancelled', cancel_reason: 'Desligado' });
            expect(res.status).toBe(200);
            expect(await statusOf(ids.wallet)).toBe('to_be_cancelled');
            expect(await balance(ids.wallet)).toBe(START);
            const p = await pay(await newToken());
            expect(p.status).toBe(200);
            expect(await balance(ids.wallet)).toBeLessThan(START);
        });

        it('pré-pago com saldo zerado: cancela na hora', async () => {
            await setItem(ids.wallet, { balance: 0 });
            const res = await block(ids.wallet, { status: 'cancelled' });
            expect(res.status).toBe(200);
            expect(await statusOf(ids.wallet)).toBe('cancelled');
        });
    });

    describe('regras de acesso e entrada', () => {
        it('outro empregador não mexe no benefício (403) e nada muda', async () => {
            const res = await block(ids.wallet, { status: 'blocked' }, otherEmployerToken);
            expect(res.status).toBe(403);
            expect(await statusOf(ids.wallet)).toBe('active');
        });

        it('benefício já cancelado: recusa nova alteração', async () => {
            await setItem(ids.walletPos, { status: 'cancelled' });
            expect((await block(ids.walletPos, { status: 'blocked' })).status).toBe(400);
            expect(await statusOf(ids.walletPos)).toBe('cancelled');
        });

        it.each([undefined, 'qualquer-coisa', 'inactive'])('status inválido (%s) é recusado e nada muda', async (status) => {
            const res = await block(ids.wallet, { status });
            expect(res.status).toBe(400);
            expect(await statusOf(ids.wallet)).toBe('active');
        });

        it('sem login: 401', async () => {
            const res = await request(app).patch('/user-item/employer').send({ user_item_uuid: ids.wallet, status: 'blocked' });
            expect(res.status).toBe(401);
        });
    });

    describe('simultaneidade com pagamentos', () => {
        it('bloquear no meio de vários pagamentos não apaga nenhum débito (saldo = inicial - pagamentos aprovados)', async () => {
            for (let round = 0; round < 3; round++) {
                await setItem(ids.wallet, { balance: START, status: 'active' });
                const codes = await Promise.all(Array.from({ length: 5 }, () => newToken()));
                const before = await prismaClient.transactions.findMany({ where: { user_item_uuid: ids.wallet, status: 'success' }, select: { uuid: true } });
                const results = await Promise.all([...codes.map((c) => pay(c)), block(ids.wallet, { status: 'blocked' })]);
                const approved = results.slice(0, 5).filter((r) => r.status === 200).length;
                const after = await prismaClient.transactions.findMany({ where: { user_item_uuid: ids.wallet, status: 'success', uuid: { notIn: before.map((b) => b.uuid) } } });
                expect(after.length).toBe(approved);
                const spent = after.reduce((s, t) => s + t.net_price, 0);
                expect(await balance(ids.wallet)).toBe(START - spent);
                expect(await statusOf(ids.wallet)).toBe('blocked');
            }
        });
    });
});
