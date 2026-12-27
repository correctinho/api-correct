import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Pagamento no balcão com token offline: o mesmo token não pode pagar duas vezes, nem sob requisições simultâneas.
const now = () => new Date().toISOString();
const CPFS = ['52998224725', '11144477735', '39053344705'];

describe('E2E - Token offline (pagamento no balcão): uso único e concorrência', () => {
    const ids = {
        user: uuidV4(), partnerUser: uuidV4(), benefit: uuidV4(), cashbackItem: uuidV4(), otherBenefit: uuidV4(),
        wallet: uuidV4(), cashbackWallet: uuidV4(), otherWallet: uuidV4(),
    };
    let businessId: string;
    let businessAccountId: string;
    let correctAccountId: string;
    let correctAccountCreatedHere = false;
    let storeToken: string;
    let seq = 0;
    const tokenIds: string[] = [];

    const body = (tokenCode: string, price = 1000) => ({ original_price: price, discount_percentage: 0, net_price: price, tokenCode });
    const payWith = (tokenCode: string, price = 1000) =>
        request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${storeToken}`).send(body(tokenCode, price));

    async function newToken(over: any = {}) {
        const uuid = uuidV4();
        tokenIds.push(uuid);
        const code = `T${Math.random().toString(36).slice(2, 7).toUpperCase()}`;
        await prismaClient.offlineToken.create({
            data: {
                uuid, token_code: code, user_info_uuid: ids.user, user_item_uuid: ids.wallet, status: 'ACTIVE',
                expires_at: new Date(Date.now() + 3600_000), sequence_number: (seq = (seq % 5) + 1), ...over,
            } as any,
        });
        return code;
    }
    const balance = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
    async function snapshot() {
        return {
            wallet: await balance(ids.wallet),
            cashback: await balance(ids.cashbackWallet),
            business: (await prismaClient.businessAccount.findUnique({ where: { uuid: businessAccountId } }))!.balance,
            platform: (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountId } }))!.balance,
        };
    }
    const delta = (a: Awaited<ReturnType<typeof snapshot>>, b: Awaited<ReturnType<typeof snapshot>>) => ({
        wallet: b.wallet - a.wallet, cashback: b.cashback - a.cashback, business: b.business - a.business, platform: b.platform - a.platform,
    });

    beforeAll(async () => {
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        const acc = await prismaClient.businessAccount.create({ data: { business_info_uuid: businessId, balance: 0, status: 'active', created_at: now() } as any });
        businessAccountId = acc.uuid;
        await prismaClient.businessUser.create({
            data: { uuid: ids.partnerUser, business_info_uuid: businessId, name: 'Caixa', user_name: `caixa_${ids.partnerUser.slice(0, 8)}`, email: `caixa-${ids.partnerUser}@t.com`, password: 'hash', is_admin: true, status: 'active' } as any,
        });
        await prismaClient.partnerConfig.create({
            data: {
                business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefit],
                admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false,
                cashback_tax: 50000, created_at: now(),
            } as any,
        });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountId = ca.uuid;
        else {
            correctAccountCreatedHere = true;
            correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any })).uuid;
        }
        for (const [uuid, name] of [[ids.benefit, 'Vale Token'], [ids.cashbackItem, 'Correct Token'], [ids.otherBenefit, 'Vale Não Aceito']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        }
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: CPFS[0], full_name: 'Dono do Token', date_of_birth: '01/01/1990', email: `tok-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        const ui = (uuid: string, item: string, name: string, balance: number) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: ids.user, item_uuid: item, item_name: name, balance, status: 'active', created_at: now() } as any });
        await ui(ids.wallet, ids.benefit, 'Vale Token', 1_000_000);
        await ui(ids.cashbackWallet, ids.cashbackItem, 'Correct', 0);
        await ui(ids.otherWallet, ids.otherBenefit, 'Vale Não Aceito', 1_000_000);
        storeToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.partnerUser }, business_info_uuid: { uuid: businessId } } as any);
    });

    beforeEach(async () => {
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: 1_000_000 } });
    });

    afterAll(async () => {
        const txs = (await prismaClient.transactions.findMany({ where: { favored_business_info_uuid: businessId }, select: { uuid: true } })).map((t) => t.uuid);
        await prismaClient.offlineTokenHistory.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: businessAccountId } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: businessId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.partnerUser } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: businessAccountId } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefit, ids.cashbackItem, ids.otherBenefit] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        if (correctAccountCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    it('pagamento normal: debita uma vez, consome o token e o dinheiro fecha (nada some, nada nasce)', async () => {
        const code = await newToken();
        const before = await snapshot();
        const res = await payWith(code);
        expect(res.status).toBe(200);
        const d = delta(before, await snapshot());
        expect(d.wallet).toBeLessThan(0);
        // quem pagou = o que a loja, a plataforma e o cashback receberam
        expect(-d.wallet).toBe(d.business + d.platform + d.cashback);
        const token = await prismaClient.offlineToken.findUnique({ where: { token_code: code } });
        expect(token!.status).toBe('CONSUMED');
        expect(await prismaClient.transactions.count({ where: { used_offline_token_code: code, status: 'success' } })).toBe(1);
    });

    it('10 requisições simultâneas com o MESMO token: só uma paga, o dinheiro sai uma única vez', async () => {
        const code = await newToken();
        const before = await snapshot();
        const results = await Promise.all(Array.from({ length: 10 }, () => payWith(code)));
        const ok = results.filter((r) => r.status === 200);
        expect(ok.length).toBe(1);
        // quem perdeu a corrida recebe erro claro de conflito, nunca 500
        for (const r of results.filter((x) => x.status !== 200)) {
            expect([403, 409]).toContain(r.status);
        }
        const d = delta(before, await snapshot());
        const paid = await prismaClient.transactions.findMany({ where: { used_offline_token_code: code } });
        expect(paid.length).toBe(1); // as perdedoras não deixam transação pendente nem duplicada
        expect(paid[0].status).toBe('success');
        expect(-d.wallet).toBe(paid[0].net_price);
        expect(-d.wallet).toBe(d.business + d.platform + d.cashback);
        expect(await prismaClient.offlineTokenHistory.count({ where: { token_code: code, event_type: 'USED_IN_TRANSACTION' } })).toBe(1);
        expect((await prismaClient.offlineToken.findUnique({ where: { token_code: code } }))!.status).toBe('CONSUMED');
    });

    it('rodadas repetidas da corrida (5 x 6 requisições): sempre exatamente um pagamento por token', async () => {
        for (let round = 0; round < 5; round++) {
            const code = await newToken();
            const results = await Promise.all(Array.from({ length: 6 }, () => payWith(code)));
            expect(results.filter((r) => r.status === 200).length).toBe(1);
            expect(await prismaClient.transactions.count({ where: { used_offline_token_code: code } })).toBe(1);
        }
    });

    it('usar o token de novo depois de consumido é recusado e não mexe em saldo', async () => {
        const code = await newToken();
        expect((await payWith(code)).status).toBe(200);
        const before = await snapshot();
        const again = await payWith(code);
        expect(again.status).toBe(403);
        expect(delta(before, await snapshot())).toEqual({ wallet: 0, cashback: 0, business: 0, platform: 0 });
    });

    it('tokens diferentes da mesma carteira, saldo para só um: o saldo nunca fica negativo', async () => {
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: 150_000 } }); // o preço da cobrança entra em reais: R$ 1.000 = 100.000 centavos
        const codes = [await newToken(), await newToken(), await newToken()];
        const results = await Promise.all(codes.map((c) => payWith(c, 1000)));
        expect(results.filter((r) => r.status === 200).length).toBe(1);
        const final = await balance(ids.wallet);
        expect(final).toBe(50_000);
        // os tokens das tentativas recusadas continuam utilizáveis (nada foi consumido por engano)
        const statuses = await prismaClient.offlineToken.findMany({ where: { token_code: { in: codes } } });
        expect(statuses.filter((t) => t.status === 'CONSUMED').length).toBe(1);
        expect(statuses.filter((t) => t.status === 'ACTIVE').length).toBe(2);
    });

    it('token expirado, revogado ou inexistente é recusado sem mexer em saldo', async () => {
        const expired = await newToken({ expires_at: new Date(Date.now() - 1000) });
        const revoked = await newToken({ status: 'REVOKED' });
        const before = await snapshot();
        expect((await payWith(expired)).status).toBe(403);
        expect((await payWith(revoked)).status).toBe(403);
        expect((await payWith('ZZZZZZ')).status).toBe(404);
        expect(delta(before, await snapshot())).toEqual({ wallet: 0, cashback: 0, business: 0, platform: 0 });
    });

    it('benefício que a loja não aceita é recusado, e o token continua ativo', async () => {
        const code = await newToken({ user_item_uuid: ids.otherWallet });
        const before = await snapshot();
        const res = await payWith(code);
        expect(res.status).toBe(403);
        expect(delta(before, await snapshot())).toEqual({ wallet: 0, cashback: 0, business: 0, platform: 0 });
        expect((await prismaClient.offlineToken.findUnique({ where: { token_code: code } }))!.status).toBe('ACTIVE');
    });
});
