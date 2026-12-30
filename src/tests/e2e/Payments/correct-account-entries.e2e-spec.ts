import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { todayBrt } from '../../../modules/CashReconciliation/application/cash-reconciliation.usecases';
import { computeExpectedBalance } from '../../../modules/CashReconciliation/domain/expected-balance';

// Lançamentos manuais na conta da Correct: tarifas/impostos (saída) e entradas que só aconteceram no banco.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const day = (d: Date) => d.toISOString().slice(0, 10);

describe('E2E - Lançamentos manuais na conta da Correct', () => {
    const ids = { admin: uuidV4(), seller: uuidV4() };
    let ta: string; let ts: string; let accountUuid: string;
    const post = (token: string | null, body: any) => request(app).post('/admin/correct-account-entries').set(token ? auth(token) : {}).send(body);
    const balance = async () => (await prismaClient.correctAccount.findUniqueOrThrow({ where: { uuid: accountUuid } })).balance;
    const valid = { direction: 'EXPENSE', reason: 'BANK_FEE', amount_cents: 1_500, description: 'Tarifa mensal da conta' };

    beforeAll(async () => {
        const mk = (uuid: string, name: string, isAdmin: boolean) => prismaClient.correctAdmin.create({ data: { uuid, name, userName: `${name}-${uuid.slice(0, 6)}`, email: `${name}-${uuid}@c.com`, password: 'h', isAdmin } });
        await mk(ids.admin, 'Bia', true); await mk(ids.seller, 'Vend', false);
        ta = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'x' } as any);
        ts = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'x' } as any);
        const acc = (await prismaClient.correctAccount.findFirst()) ?? (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: new Date().toISOString() } }));
        accountUuid = acc.uuid;
        await prismaClient.correctAccount.update({ where: { uuid: accountUuid }, data: { balance: 10_000 } });
        jest.spyOn(AxiosSlackProvider.prototype, 'sendMessage').mockResolvedValue(undefined);
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_entry_uuid: { not: null } } });
        await prismaClient.correctAccountEntry.deleteMany({});
        await prismaClient.cashReconciliation.deleteMany({});
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('acesso e validações', () => {
        it('sem login 401; vendedor 403 (criar e listar)', async () => {
            expect((await post(null, valid)).status).toBe(401);
            expect((await post(ts, valid)).status).toBe(403);
            expect((await request(app).get('/admin/correct-account-entries').set(auth(ts))).status).toBe(403);
        });
        it.each([
            ['tipo inválido', { direction: 'X' }],
            ['motivo de entrada em saída', { reason: 'EXTERNAL_DEPOSIT' }],
            ['motivo inexistente', { reason: 'FOO' }],
            ['valor zero', { amount_cents: 0 }], ['valor negativo', { amount_cents: -5 }], ['valor decimal', { amount_cents: 10.5 }],
            ['valor em texto', { amount_cents: '100' }], ['valor acima do teto', { amount_cents: 100_000_001 }],
            ['descrição curta', { description: 'curta' }], ['descrição longa', { description: 'x'.repeat(301) }], ['sem descrição', { description: undefined }],
            ['data inválida', { reference_date: '2026-02-30' }], ['data em texto', { reference_date: 'ontem' }],
            ['data no futuro', { reference_date: day(new Date(todayBrt(new Date()).getTime() + 86_400_000)) }],
        ])('recusa %s e não mexe no saldo nem grava', async (_n, patch) => {
            const before = await balance();
            expect((await post(ta, { ...valid, ...(patch as any) })).status).toBe(400);
            expect(await balance()).toBe(before);
            expect(await prismaClient.correctAccountEntry.count()).toBe(0);
        });
    });

    describe('lançamentos', () => {
        it('saída: diminui a conta, grava o lançamento e o extrato (SERVICE_COST) ligados entre si', async () => {
            const r = await post(ta, valid);
            expect(r.status).toBe(201);
            expect(r.body).toMatchObject({ direction: 'EXPENSE', reason: 'BANK_FEE', reason_label: 'Tarifa bancária', amount_cents: 1_500, created_by_name: 'Bia', reference_date: day(todayBrt(new Date())) });
            expect(await balance()).toBe(8_500);
            const h = await prismaClient.correctAccountHistory.findMany({ where: { related_entry_uuid: r.body.uuid } });
            expect(h).toHaveLength(1);
            expect(h[0]).toMatchObject({ event_type: 'SERVICE_COST', amount: -1_500, balance_before: 10_000, balance_after: 8_500 });
        });
        it('entrada: aumenta a conta e grava o extrato (MANUAL_ADJUSTMENT) com data de um dia anterior', async () => {
            const ontem = day(new Date(todayBrt(new Date()).getTime() - 86_400_000));
            const r = await post(ta, { direction: 'ENTRY', reason: 'BANK_YIELD', amount_cents: 700, description: 'Rendimento da conta no mês', reference_date: ontem });
            expect(r.status).toBe(201);
            expect(r.body.reference_date).toBe(ontem);
            expect(await balance()).toBe(9_200);
            const h = await prismaClient.correctAccountHistory.findFirstOrThrow({ where: { related_entry_uuid: r.body.uuid } });
            expect(h).toMatchObject({ event_type: 'MANUAL_ADJUSTMENT', amount: 700, balance_before: 8_500, balance_after: 9_200 });
        });
        it('saída maior que o saldo é aceita (a tarifa já foi cobrada pelo banco) e deixa a conta negativa', async () => {
            const r = await post(ta, { ...valid, amount_cents: 20_000, description: 'Imposto retido pelo banco' });
            expect(r.status).toBe(201);
            expect(await balance()).toBe(-10_800);
            await prismaClient.correctAccount.update({ where: { uuid: accountUuid }, data: { balance: 9_200 } });
        });
        it('dois lançamentos ao mesmo tempo: nenhum se perde e o extrato encadeia', async () => {
            const [a, b] = await Promise.all([post(ta, { ...valid, amount_cents: 300 }), post(ta, { ...valid, amount_cents: 200 })]);
            expect([a.status, b.status]).toEqual([201, 201]);
            expect(await balance()).toBe(8_700);
            const hs = await prismaClient.correctAccountHistory.findMany({ where: { related_entry_uuid: { in: [a.body.uuid, b.body.uuid] } } });
            expect(hs.every((h) => h.balance_after - h.balance_before === h.amount)).toBe(true);
            await prismaClient.correctAccount.update({ where: { uuid: accountUuid }, data: { balance: 9_200 } });
        });
        it('lista: mais recente primeiro, com nome de quem lançou e paginação', async () => {
            const r = await request(app).get('/admin/correct-account-entries?limit=2').set(auth(ta));
            expect(r.status).toBe(200);
            expect(r.body.data).toHaveLength(2);
            expect(r.body.data[0].created_by_name).toBe('Bia');
            expect(r.body.meta.total).toBeGreaterThanOrEqual(4);
            expect(new Date(r.body.data[0].created_at).getTime()).toBeGreaterThanOrEqual(new Date(r.body.data[1].created_at).getTime());
        });
    });

    it('integração com a conferência de caixa: a tarifa lançada faz o caixa voltar a fechar', async () => {
        const exp = (await computeExpectedBalance(prismaClient as any)).expected_balance;
        const bankAfterFee = exp - 400; // o banco cobrou R$ 4,00 que o sistema ainda não conhece
        const before = await request(app).post('/admin/cash-reconciliations').set(auth(ta)).send({ bank_balance_cents: bankAfterFee });
        expect(before.body).toMatchObject({ status: 'DIFFERENCE', difference_cents: -400 });
        expect((await post(ta, { ...valid, amount_cents: 400, description: 'Tarifa de TED cobrada pelo banco' })).status).toBe(201);
        const after = await request(app).post('/admin/cash-reconciliations').set(auth(ta)).send({ bank_balance_cents: bankAfterFee });
        expect(after.body).toMatchObject({ status: 'OK', difference_cents: 0 });
    });
});
