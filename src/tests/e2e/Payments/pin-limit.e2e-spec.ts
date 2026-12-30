import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import redisClient from '../../../infra/redis/redis.client';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';

// Limite de tentativas de PIN e PIN obrigatório na transferência (TEI).
const now = () => new Date().toISOString();
// CPFs válidos (a API valida o documento); outros e2e usam outros, e cada arquivo roda em schema isolado.
const cpfs = { payer: '52998224725', payee: '11144477735' } as Record<string, string>;

describe('E2E - Limite de tentativas de PIN e PIN na transferência (TEI)', () => {
    const hub = process.env.CORRECT_ITEM_UUID as string;
    const ids = {
        payerInfo: uuidV4(), payerAuth: uuidV4(), payeeInfo: uuidV4(), payeeAuth: uuidV4(),
        payerWallet: uuidV4(), payeeWallet: uuidV4(), benefit: uuidV4(), benefitWallet: uuidV4(),
    };
    let payerToken: string;
    let hubCreatedHere = false;

    const keys = () => [`pin_attempts:transaction:${ids.payerInfo}`, `pin_attempts:pin-change:${ids.payerAuth}`];
    const clearLocks = async () => { for (const k of keys()) await redisClient.del(k); };
    const balance = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
    const tei = (body: any, token = payerToken) =>
        request(app).post('/tei/transfer').set('Authorization', `Bearer ${token}`).send({ payeeUserInfoUuid: ids.payeeInfo, amount: 50, ...body });
    const internal = (body: any) =>
        request(app).post('/tei/transfer/internal').set('Authorization', `Bearer ${payerToken}`)
            .send({ originUserItemUuid: ids.payerWallet, destinationUserItemUuid: ids.benefitWallet, amountInCents: 1000, ...body });

    beforeAll(async () => {
        expect(hub).toBeTruthy();
        if (!(await prismaClient.item.findUnique({ where: { uuid: hub } }))) {
            hubCreatedHere = true;
            await prismaClient.item.create({ data: { uuid: hub, name: 'Correct', description: 'Correct', item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        }
        await prismaClient.item.create({ data: { uuid: ids.benefit, name: 'Vale PIN', description: 'd', item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        for (const [info, auth, label] of [[ids.payerInfo, ids.payerAuth, 'payer'], [ids.payeeInfo, ids.payeeAuth, 'payee']]) {
            const doc = cpfs[label as string];
            await prismaClient.userInfo.create({ data: { uuid: info, document: doc, full_name: `Usuário ${label}`, date_of_birth: '01/01/2000' } as any });
            await prismaClient.userAuth.create({
                data: {
                    uuid: auth, user_info_uuid: info, document: doc, email: `${label}-${auth}@teste.com`,
                    password: await bcrypt.hash('senha-correta', 4), transaction_pin: await bcrypt.hash('1234', 4),
                    is_active: true, is_email_verified: true,
                } as any,
            });
        }
        await prismaClient.userItem.create({ data: { uuid: ids.payerWallet, user_info_uuid: ids.payerInfo, item_uuid: hub, item_name: 'Correct', balance: 100000, status: 'active' } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.payeeWallet, user_info_uuid: ids.payeeInfo, item_uuid: hub, item_name: 'Correct', balance: 0, status: 'active' } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.benefitWallet, user_info_uuid: ids.payerInfo, item_uuid: ids.benefit, item_name: 'Vale PIN', balance: 0, status: 'active' } as any });
        payerToken = new AppUserJWToken().create({ uuid: { uuid: ids.payerAuth } } as any);
    });

    beforeEach(async () => {
        await clearLocks();
        await prismaClient.userItem.update({ where: { uuid: ids.payerWallet }, data: { balance: 100000 } });
        await prismaClient.userItem.update({ where: { uuid: ids.payeeWallet }, data: { balance: 0 } });
    });

    afterAll(async () => {
        await clearLocks();
        const items = [ids.payerWallet, ids.payeeWallet, ids.benefitWallet];
        const txs = (await prismaClient.transactions.findMany({ where: { user_item_uuid: { in: items } }, select: { uuid: true } })).map((t) => t.uuid);
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: items } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.userItem.deleteMany({ where: { uuid: { in: items } } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: { in: [ids.payerAuth, ids.payeeAuth] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.payerInfo, ids.payeeInfo] } } });
        await prismaClient.item.deleteMany({ where: { uuid: ids.benefit } });
        if (hubCreatedHere) await prismaClient.item.deleteMany({ where: { uuid: hub } });
    });

    describe('Transferência entre usuários exige PIN', () => {
        it('sem PIN: 400 e nada é transferido', async () => {
            const res = await tei({});
            expect(res.status).toBe(400);
            expect(await balance(ids.payeeWallet)).toBe(0);
        });

        it('PIN errado: 403 com o número de tentativas restantes e nada é transferido', async () => {
            const res = await tei({ incoming_pin: '0000' });
            expect(res.status).toBe(403);
            expect(res.body.error).toContain('Restam 4 tentativas');
            expect(await balance(ids.payerWallet)).toBe(100000);
            expect(await balance(ids.payeeWallet)).toBe(0);
        });

        it('PIN certo: transfere R$ 50,00', async () => {
            const res = await tei({ incoming_pin: '1234' });
            expect(res.status).toBe(200);
            expect(await balance(ids.payerWallet)).toBe(95000);
            expect(await balance(ids.payeeWallet)).toBe(5000);
        });

        it('usuário que nunca criou o PIN recebe 403', async () => {
            await prismaClient.userAuth.update({ where: { uuid: ids.payerAuth }, data: { transaction_pin: null } });
            try {
                const res = await tei({ incoming_pin: '1234' });
                expect(res.status).toBe(403);
            } finally {
                await prismaClient.userAuth.update({ where: { uuid: ids.payerAuth }, data: { transaction_pin: await bcrypt.hash('1234', 4) } });
            }
        });
    });

    describe('Transferência entre os próprios cartões exige PIN', () => {
        it('sem PIN: 400', async () => {
            expect((await internal({})).status).toBe(400);
            expect(await balance(ids.benefitWallet)).toBe(0);
        });
        it('PIN errado: 403', async () => {
            const res = await internal({ incoming_pin: '0000' });
            expect(res.status).toBe(403);
            expect(res.body.error).toContain('Restam 4 tentativas');
        });
    });

    describe('Bloqueio por tentativas', () => {
        it('depois de 5 PINs errados o usuário fica bloqueado (429), até com o PIN certo', async () => {
            for (let i = 0; i < 5; i++) expect((await tei({ incoming_pin: '0000' })).status).toBe(403);
            const blocked = await tei({ incoming_pin: '1234' });
            expect(blocked.status).toBe(429);
            expect(blocked.body.error).toMatch(/bloqueado/i);
            expect(await balance(ids.payeeWallet)).toBe(0);
            // o bloqueio vale para os demais fluxos com PIN (mesmo escopo)
            expect((await internal({ incoming_pin: '1234' })).status).toBe(429);
        });

        it('acertar o PIN zera a contagem', async () => {
            for (let i = 0; i < 3; i++) await tei({ incoming_pin: '0000' });
            expect((await tei({ incoming_pin: '1234' })).status).toBe(200);
            for (let i = 0; i < 4; i++) expect((await tei({ incoming_pin: '0000' })).status).toBe(403);
            expect((await tei({ incoming_pin: '1234' })).status).toBe(200);
        });

        it('30 tentativas simultâneas: no máximo 5 conferem o PIN, o restante é bloqueado', async () => {
            const results = await Promise.all(Array.from({ length: 30 }, () => tei({ incoming_pin: '0000' })));
            expect(results.filter((r) => r.status === 403).length).toBeLessThanOrEqual(5);
            expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(25);
            expect((await tei({ incoming_pin: '1234' })).status).toBe(429);
        });

        it('o bloqueio expira sozinho (a chave tem validade de 15 minutos)', async () => {
            for (let i = 0; i < 5; i++) await tei({ incoming_pin: '0000' });
            const ttl = await redisClient.ttl(keys()[0]);
            expect(ttl).toBeGreaterThan(14 * 60);
            expect(ttl).toBeLessThanOrEqual(15 * 60);
            await redisClient.del(keys()[0]); // simula a expiração
            expect((await tei({ incoming_pin: '1234' })).status).toBe(200);
        });
    });

    describe('Troca do PIN pela senha também tem limite', () => {
        const setPin = (password: string) =>
            request(app).post('/app-user/transaction-pin').set('Authorization', `Bearer ${payerToken}`).send({ password, newPin: '4321' });

        it('5 senhas erradas bloqueiam a troca, mesmo com a senha certa', async () => {
            for (let i = 0; i < 5; i++) expect((await setPin('senha-errada')).status).toBe(403);
            expect((await setPin('senha-correta')).status).toBe(429);
        });

        it('"esqueci o PIN": trocar o PIN com a senha certa libera o bloqueio dos pagamentos', async () => {
            for (let i = 0; i < 5; i++) await tei({ incoming_pin: '0000' });
            expect((await tei({ incoming_pin: '1234' })).status).toBe(429);
            expect((await setPin('senha-correta')).status).toBe(200); // PIN passa a ser 4321
            expect((await tei({ incoming_pin: '4321' })).status).toBe(200);
            await prismaClient.userAuth.update({ where: { uuid: ids.payerAuth }, data: { transaction_pin: await bcrypt.hash('1234', 4) } });
        });
    });
});
