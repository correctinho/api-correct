import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

/**
 * Sincronização do Mega App com o banco no modelo offline.
 *
 * O app guarda os tokens no IndexedDB do aparelho e NUNCA avisa o servidor qual token usou: o banco só fica sabendo
 * quando a loja cobra. Por isso a reconciliação depende da sincronização (GET /app-user/offline-tokens, feita no login e
 * ao reconectar). `AppSim` repete, linha a linha, o algoritmo de megapp-correct/src/utils/indexedDB.ts e
 * services/syncService.ts, e os testes conferem a regra de ouro:
 *   "todo token que o app mostraria agora está ATIVO no banco, e todo token ATIVO do banco está no app depois de sincronizar".
 */
const now = () => new Date().toISOString();

type LocalToken = { token_code: string; user_item_uuid: string; expires_at: Date; status: string };

class AppSim {
    store = new Map<string, LocalToken>();
    constructor(private readonly jwt: string) { }

    private asLocal(t: any): LocalToken {
        return { token_code: t.token_code, user_item_uuid: t.user_item_uuid, expires_at: new Date(t.expires_at), status: t.status };
    }
    // indexedDBManager.saveTokens: troca só os tokens do MESMO cartão
    saveTokens(tokens: LocalToken[], userItemUuid: string) {
        for (const [code, t] of [...this.store]) if (t.user_item_uuid === userItemUuid) this.store.delete(code);
        for (const t of tokens) this.store.set(t.token_code, t);
    }
    // syncService.syncOfflineTokens
    async sync(): Promise<number> {
        const res = await request(app).get('/app-user/offline-tokens').set('Authorization', `Bearer ${this.jwt}`);
        if (res.status !== 200) return res.status;
        this.store.clear();
        const tokens = res.body.offlineTokens.map((t: any) => this.asLocal(t));
        if (tokens.length > 0) this.saveTokens(tokens, tokens[0].user_item_uuid);
        return 200;
    }
    // TokenOfflineTab.handleActivateToken / handleChangeCard (comportamento atual do app)
    async activate(userItemUuid: string, opts: { clearOtherCards: boolean }) {
        const res = await request(app).post('/app-user/activate-token').set('Authorization', `Bearer ${this.jwt}`).send({ userItemUuid });
        expect(res.status).toBe(201);
        const tokens: LocalToken[] = res.body.offlineTokens.map((t: any) => this.asLocal(t));
        if (opts.clearOtherCards) this.store.clear();
        this.saveTokens(tokens, tokens[0].user_item_uuid);
    }
    // indexedDBManager.popNextAvailableToken: o token sai do aparelho quando é EXIBIDO
    pop(): LocalToken | null {
        const list = [...this.store.values()].filter((t) => t.status === 'ACTIVE' && t.expires_at > new Date());
        if (!list.length) return null;
        list.sort((a, b) => a.expires_at.getTime() - b.expires_at.getTime());
        this.store.delete(list[0].token_code);
        return list[0];
    }
    active() { return [...this.store.values()].filter((t) => t.status === 'ACTIVE' && t.expires_at > new Date()); }
    codes() { return this.active().map((t) => t.token_code).sort(); }
}

describe('E2E - Sincronização do app (modo offline) com o banco', () => {
    const ids = {
        user: uuidV4(), userAuth: uuidV4(), partnerUser: uuidV4(), benefitA: uuidV4(), benefitB: uuidV4(), cashbackItem: uuidV4(),
        walletA: uuidV4(), walletB: uuidV4(), cashbackWallet: uuidV4(),
    };
    let businessId: string;
    let businessAccountId: string;
    let correctAccountId: string;
    let correctAccountCreatedHere = false;
    let jwt: string;
    let storeToken: string;

    const dbActive = async () => (await prismaClient.offlineToken.findMany({
        where: { user_info_uuid: ids.user, status: 'ACTIVE', expires_at: { gt: new Date() } },
    }));
    const dbCodes = async () => (await dbActive()).map((t) => t.token_code).sort();
    const dbStatus = async (code: string) => (await prismaClient.offlineToken.findUnique({ where: { token_code: code } }))?.status ?? 'APAGADO';
    const charge = (tokenCode: string, price = 10) =>
        request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${storeToken}`)
            .send({ original_price: price, discount_percentage: 0, net_price: price, tokenCode });
    const walletBalance = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
    const newApp = () => new AppSim(jwt);

    async function resetTokens() {
        await prismaClient.offlineTokenHistory.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.user } });
    }

    beforeAll(async () => {
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        businessAccountId = (await prismaClient.businessAccount.create({ data: { business_info_uuid: businessId, balance: 0, status: 'active', created_at: now() } as any })).uuid;
        await prismaClient.businessUser.create({
            data: { uuid: ids.partnerUser, business_info_uuid: businessId, name: 'Caixa', user_name: `caixa_${ids.partnerUser.slice(0, 8)}`, email: `caixa-${ids.partnerUser}@t.com`, password: 'hash', is_admin: true, status: 'active' } as any,
        });
        await prismaClient.partnerConfig.create({
            data: {
                business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefitA, ids.benefitB],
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
        for (const [uuid, name] of [[ids.benefitA, 'Vale A'], [ids.benefitB, 'Vale B'], [ids.cashbackItem, 'Correct Sync']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        }
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Usuário Sync', date_of_birth: '01/01/1990', email: `sync-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        await prismaClient.userAuth.create({ data: { uuid: ids.userAuth, user_info_uuid: ids.user, document: '52998224725', email: `sync-${ids.user}@t.com`, password: 'hash', is_active: true, is_email_verified: true } as any });
        const ui = (uuid: string, item: string, name: string, balance: number) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: ids.user, item_uuid: item, item_name: name, balance, status: 'active', created_at: now() } as any });
        await ui(ids.walletA, ids.benefitA, 'Vale A', 10_000_000);
        await ui(ids.walletB, ids.benefitB, 'Vale B', 10_000_000);
        await ui(ids.cashbackWallet, ids.cashbackItem, 'Correct', 0);
        jwt = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);
        storeToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.partnerUser }, business_info_uuid: { uuid: businessId } } as any);
    });

    beforeEach(resetTokens);

    afterAll(async () => {
        const txs = (await prismaClient.transactions.findMany({ where: { favored_business_info_uuid: businessId }, select: { uuid: true } })).map((t) => t.uuid);
        await resetTokens();
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: businessAccountId } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: ids.userAuth } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: businessId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.partnerUser } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: businessAccountId } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.benefitA, ids.benefitB, ids.cashbackItem] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        if (correctAccountCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    describe('Ativação e sincronização básica', () => {
        it('depois de ativar, o aparelho tem exatamente os 5 tokens ativos do banco', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            expect(a.codes()).toHaveLength(5);
            expect(a.codes()).toEqual(await dbCodes());
        });

        it('sincronizar num aparelho vazio (login em outro celular) traz exatamente os tokens do banco, com os mesmos dados', async () => {
            await newApp().activate(ids.walletA, { clearOtherCards: false });
            const second = newApp();
            expect(await second.sync()).toBe(200);
            expect(second.codes()).toEqual(await dbCodes());
            for (const row of await dbActive()) {
                const local = second.store.get(row.token_code)!;
                expect(local.user_item_uuid).toBe(row.user_item_uuid);
                expect(local.expires_at.getTime()).toBe(row.expires_at.getTime());
            }
        });

        it('sincronizar duas vezes seguidas não muda nada (idempotente)', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            await a.sync();
            const first = a.codes();
            await a.sync();
            expect(a.codes()).toEqual(first);
            expect(await dbCodes()).toEqual(first);
        });

        it('usuário que nunca ativou: sincronizar não cria tokens', async () => {
            const a = newApp();
            expect(await a.sync()).toBe(200);
            expect(a.codes()).toHaveLength(0);
            expect(await dbCodes()).toHaveLength(0);
        });
    });

    describe('Uso do token no balcão e reconciliação', () => {
        it('token usado na loja: o banco consome, e a próxima sincronização repõe o lote sem o token usado', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const shown = a.pop()!; // o app exibe e remove do aparelho
            expect((await charge(shown.token_code)).status).toBe(200);
            expect(await dbStatus(shown.token_code)).toBe('CONSUMED');

            expect(await a.sync()).toBe(200);
            expect(a.codes()).toHaveLength(5); // lote reposto
            expect(a.codes()).not.toContain(shown.token_code);
            expect(a.codes()).toEqual(await dbCodes());
            expect(await dbStatus(shown.token_code)).toBe('APAGADO'); // limpeza do consumido na sincronização
        });

        it('token exibido mas NÃO cobrado: continua ativo no banco e volta ao aparelho na sincronização', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const shown = a.pop()!;
            expect(a.codes()).toHaveLength(4);
            expect(await dbCodes()).toContain(shown.token_code);
            await a.sync();
            expect(a.codes()).toContain(shown.token_code);
            expect(a.codes()).toEqual(await dbCodes());
        });

        it('aparelho desatualizado mostra um token que a loja já consumiu: o servidor recusa e nenhum dinheiro se move; sincronizar corrige', async () => {
            const phone1 = newApp();
            await phone1.activate(ids.walletA, { clearOtherCards: false });
            const phone2 = newApp();
            await phone2.sync(); // segundo aparelho com o mesmo lote

            const shown = phone2.pop()!;
            expect((await charge(shown.token_code)).status).toBe(200); // pago pelo aparelho 2

            // o aparelho 1 não sabe: ainda tem o token no IndexedDB e vai exibi-lo
            expect(phone1.codes()).toContain(shown.token_code);
            const before = await walletBalance(ids.walletA);
            const stale = phone1.store.get(shown.token_code)!;
            const rejected = await charge(stale.token_code);
            expect(rejected.status).toBe(403);
            expect(await walletBalance(ids.walletA)).toBe(before);

            await phone1.sync();
            expect(phone1.codes()).not.toContain(shown.token_code);
            expect(phone1.codes()).toEqual(await dbCodes());
        });

        it('com internet, sincronizar ANTES de exibir (refreshTokensBeforeShow) impede mostrar um token que outro aparelho já cobrou', async () => {
            const phone1 = newApp();
            await phone1.activate(ids.walletA, { clearOtherCards: false });
            const phone2 = newApp();
            await phone2.sync();
            // o aparelho 2 usaria primeiro o de vencimento mais próximo; força o mesmo token nos dois
            const target = phone2.pop()!;
            expect((await charge(target.token_code)).status).toBe(200);

            await phone1.sync(); // passo novo do app antes de exibir
            for (let i = 0; i < 5; i++) {
                const shown = phone1.pop();
                expect(shown?.token_code).not.toBe(target.token_code);
                if (shown) expect((await charge(shown.token_code, 1)).status).toBe(200);
            }
        });

        it('cada token ativo do aparelho, depois de sincronizar, é aceito pela loja (nenhum "token morto")', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            for (let i = 0; i < 2; i++) await charge(a.pop()!.token_code);
            await a.sync();
            const codes = a.codes();
            expect(codes).toHaveLength(5);
            const results = [];
            for (const c of codes) results.push((await charge(c)).status);
            expect(results.every((s) => s === 200)).toBe(true);
        });
    });

    describe('Troca de cartão', () => {
        it('o banco revoga os tokens do cartão antigo e o novo lote só tem o cartão novo', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const oldCodes = a.codes();
            await a.activate(ids.walletB, { clearOtherCards: false });
            for (const c of oldCodes) expect(await dbStatus(c)).toBe('REVOKED');
            const active = await dbActive();
            expect(active).toHaveLength(5);
            expect(active.every((t) => t.user_item_uuid === ids.walletB)).toBe(true);
        });

        it('COMPORTAMENTO ATUAL DO APP: ao trocar de cartão os tokens revogados do cartão antigo continuam no aparelho e podem ser exibidos', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const oldCodes = a.codes();
            await a.activate(ids.walletB, { clearOtherCards: false }); // como TokenOfflineTab.handleChangeCard faz hoje

            // 10 tokens "ativos" no aparelho, mas só 5 valem no banco
            expect(a.codes()).toHaveLength(10);
            expect(a.codes()).not.toEqual(await dbCodes());
            // o app exibe primeiro o de vencimento mais próximo: um dos revogados
            const shown = a.pop()!;
            expect(oldCodes).toContain(shown.token_code);
            expect((await charge(shown.token_code)).status).toBe(403); // a loja recusa
        });

        it('CORREÇÃO PROPOSTA: limpar os tokens dos outros cartões ao ativar deixa o aparelho igual ao banco', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: true });
            await a.activate(ids.walletB, { clearOtherCards: true });
            expect(a.codes()).toEqual(await dbCodes());
            expect((await charge(a.pop()!.token_code)).status).toBe(200);
        });

        it('sincronizar corrige o aparelho mesmo com o comportamento atual (rede de segurança)', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            await a.activate(ids.walletB, { clearOtherCards: false });
            await a.sync();
            expect(a.codes()).toEqual(await dbCodes());
        });
    });

    describe('Validade', () => {
        it('token vencido no banco some na sincronização e o lote é reposto com validade futura', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const victim = a.codes()[0];
            await prismaClient.offlineToken.update({ where: { token_code: victim }, data: { expires_at: new Date(Date.now() - 1000) } });
            await a.sync();
            expect(a.codes()).not.toContain(victim);
            expect(a.codes()).toHaveLength(5);
            expect(a.codes()).toEqual(await dbCodes());
            expect(a.active().every((t) => t.expires_at.getTime() > Date.now())).toBe(true);
        });
    });

    describe('Concorrência (dois aparelhos, toque duplo, login e reconexão ao mesmo tempo)', () => {
        it('3 sincronizações simultâneas com o lote incompleto: o banco continua com no máximo 5 tokens ativos e nenhuma falha 500', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            for (let i = 0; i < 2; i++) await charge(a.pop()!.token_code); // 2 consumidos: o lote precisa de reposição
            const results = await Promise.all([1, 2, 3].map(() => newApp().sync()));
            expect(results.every((s) => s === 200)).toBe(true);
            expect(await dbActive()).toHaveLength(5);
        });

        it('5 rodadas de sincronizações simultâneas: o lote nunca passa de 5 e o aparelho termina igual ao banco', async () => {
            await newApp().activate(ids.walletA, { clearOtherCards: false });
            for (let round = 0; round < 5; round++) {
                const phones = [newApp(), newApp(), newApp(), newApp()];
                const first = [...(await dbActive())][0];
                await charge(first.token_code); // sempre há uma reposição pendente
                const statuses = await Promise.all(phones.map((p) => p.sync()));
                expect(statuses.every((s) => s === 200)).toBe(true);
                expect(await dbActive()).toHaveLength(5);
            }
            const final = newApp();
            await final.sync();
            expect(final.codes()).toEqual(await dbCodes());
        });

        it('toque duplo em "Ativar" (2 ativações simultâneas): o banco termina com exatamente 5 tokens ativos', async () => {
            const res = await Promise.all([1, 2].map(() =>
                request(app).post('/app-user/activate-token').set('Authorization', `Bearer ${jwt}`).send({ userItemUuid: ids.walletA })));
            expect(res.every((r) => r.status === 201)).toBe(true);
            expect(await dbActive()).toHaveLength(5);
        });

        it('cobrança acontece no meio de uma sincronização: nenhum token cobrado fica "ativo" no aparelho depois de uma nova sincronização', async () => {
            const a = newApp();
            await a.activate(ids.walletA, { clearOtherCards: false });
            const target = a.codes()[0];
            const [, syncStatus] = await Promise.all([charge(target), newApp().sync()]);
            expect(syncStatus).toBe(200);
            await a.sync();
            expect(a.codes()).not.toContain(target);
            expect(a.codes()).toEqual(await dbCodes());
        });
    });
});
