import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { OneSignalPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/implementations/onesignal-push-notification.provider';
import { runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';
import { newDateF } from '../../../utils/date';

// Crédito manual: o admin da Correct leva dinheiro da conta da Correct para a carteira Correct de um usuário, com extrato nos dois lados.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const THRESHOLD = 500_000;

describe('E2E - Crédito manual na carteira Correct', () => {
    const ids = { admin1: uuidV4(), admin2: uuidV4(), seller: uuidV4(), user: uuidV4(), blocked: uuidV4(), otherItem: uuidV4(), otherUserItem: uuidV4(), item: uuidV4() };
    let t1: string; let t2: string; let ts: string; let correctUuid: string; let push: jest.SpyInstance;
    const walletOf = () => prismaClient.userItem.findFirst({ where: { user_info_uuid: ids.user, item_name: 'Correct' } });
    const correctBalance = async () => (await prismaClient.correctAccount.findFirstOrThrow()).balance;
    const setCorrect = (balance: number) => prismaClient.correctAccount.update({ where: { uuid: correctUuid }, data: { balance } });
    const credit = (t: string | null, body: any) => request(app).post('/admin/manual-credits').set(t ? auth(t) : {}).send(body);
    const ok = (over: any = {}) => ({ user_info_uuid: ids.user, amount_cents: 10_000, reason: 'PARTNER_PAYMENT', description: 'Repasse de agosto, contrato 123', ...over });

    beforeAll(async () => {
        const mk = (uuid: string, name: string, isAdmin: boolean) => prismaClient.correctAdmin.create({ data: { uuid, name, userName: `${name}-${uuid.slice(0, 6)}`, email: `${name}-${uuid}@c.com`, password: 'h', isAdmin } });
        await mk(ids.admin1, 'Ana', true); await mk(ids.admin2, 'Bia', true); await mk(ids.seller, 'Vend', false);
        const tok = (u: string) => new JWTToken().create({ uuid: { uuid: u }, userName: 'x' } as any);
        t1 = tok(ids.admin1); t2 = tok(ids.admin2); ts = tok(ids.seller);
        const acc = (await prismaClient.correctAccount.findFirst()) ?? (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: newDateF(new Date()) } }));
        correctUuid = acc.uuid;
        await setCorrect(5_000_000);
        const user = (uuid: string, status: string, doc: string) => prismaClient.userInfo.create({ data: { uuid, document: doc, full_name: `Usuário ${doc}`, date_of_birth: '01/01/1990', email: `mc-${uuid}@t.com`, status, created_at: newDateF(new Date()) } as any });
        await user(ids.user, 'active', '52998224725'); await user(ids.blocked, 'inactive', '11144477735');
        await prismaClient.item.create({ data: { uuid: ids.item, name: 'Correct', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: newDateF(new Date()) } as any });
        process.env.CORRECT_ITEM_UUID = ids.item;
        await prismaClient.item.create({ data: { uuid: ids.otherItem, name: 'Vale', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: newDateF(new Date()) } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.otherUserItem, user_info_uuid: ids.user, item_uuid: ids.otherItem, item_name: 'Vale', balance: 777, status: 'active', created_at: newDateF(new Date()) } as any });
        push = jest.spyOn(OneSignalPushNotificationProvider.prototype, 'sendPushNotification').mockResolvedValue({ success: true } as any);
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        await prismaClient.userItemHistory.deleteMany({ where: { UserItem: { user_info_uuid: ids.user } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_manual_credit_uuid: { not: null } } });
        await prismaClient.manualCredit.deleteMany({ where: { created_by: { in: [ids.admin1, ids.admin2] } } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.user, ids.blocked] } } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.item, ids.otherItem] } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin1, ids.admin2, ids.seller] } } });
    });

    describe('acesso e validações', () => {
        it('sem login 401; vendedor (não administrador) 403', async () => {
            expect((await credit(null, ok())).status).toBe(401);
            expect((await credit(ts, ok())).status).toBe(403);
            expect((await request(app).get('/admin/manual-credits').set(auth(ts))).status).toBe(403);
            expect((await request(app).get('/admin/manual-credits/report?month=2026-12').set(auth(ts))).status).toBe(403);
        });
        it.each([[0], [-100], [10.5], ['100'], [null]])('valor inválido (%p) é recusado e nada é gravado', async (bad) => {
            expect((await credit(t1, ok({ amount_cents: bad }))).status).toBe(400);
            expect(await prismaClient.manualCredit.count()).toBe(0);
        });
        it('valor acima do máximo (R$ 1.000.000,00) é recusado com mensagem clara', async () => {
            const res = await credit(t1, ok({ amount_cents: 100_000_001 }));
            expect(res.status).toBe(400);
            expect(res.body.error).toContain('máximo');
        });
        it('motivo fora da lista, descrição curta/ausente, usuário inexistente (404) e usuário inativo (400) são recusados', async () => {
            expect((await credit(t1, ok({ reason: 'QUALQUER' }))).status).toBe(400);
            expect((await credit(t1, ok({ description: 'curta' }))).status).toBe(400);
            expect((await credit(t1, ok({ description: undefined }))).status).toBe(400);
            expect((await credit(t1, ok({ user_info_uuid: uuidV4() }))).status).toBe(404);
            expect((await credit(t1, ok({ user_info_uuid: ids.blocked }))).status).toBe(400);
            expect(await prismaClient.manualCredit.count()).toBe(0);
            expect(await correctBalance()).toBe(5_000_000);
        });
    });

    describe('crédito até o teto: feito na hora', () => {
        let uuid: string;
        it('credita a carteira Correct (criando-a se faltar), debita a conta da Correct e avisa o usuário', async () => {
            expect(await walletOf()).toBeNull();
            const res = await credit(t1, ok());
            expect(res.status).toBe(201);
            expect(res.body).toMatchObject({ status: 'COMPLETED', amount_cents: 10_000, created_by: ids.admin1, reason: 'PARTNER_PAYMENT' });
            uuid = res.body.uuid;
            expect((await walletOf())!.balance).toBe(10_000);
            expect(await correctBalance()).toBe(4_990_000);
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ userIds: [ids.user], message: expect.stringContaining('100,00') }));
        });
        it('tem extrato nos dois lados, apontando para o crédito, com saldos antes/depois coerentes', async () => {
            const uh = await prismaClient.userItemHistory.findFirstOrThrow({ where: { related_manual_credit_uuid: uuid } });
            expect(uh).toMatchObject({ event_type: 'MANUAL_CREDIT', amount: 10_000, balance_before: 0, balance_after: 10_000 });
            const ch = await prismaClient.correctAccountHistory.findFirstOrThrow({ where: { related_manual_credit_uuid: uuid } });
            expect(ch).toMatchObject({ event_type: 'MANUAL_CREDIT_SENT', amount: -10_000, balance_before: 5_000_000, balance_after: 4_990_000 });
        });
        it('só a carteira Correct recebe: outro benefício do usuário não muda', async () => {
            expect((await prismaClient.userItem.findUniqueOrThrow({ where: { uuid: ids.otherUserItem } })).balance).toBe(777);
        });
        it('exatamente no teto (R$ 5.000,00) ainda é feito na hora', async () => {
            const res = await credit(t1, ok({ amount_cents: THRESHOLD, reason: 'BONUS' }));
            expect(res.status).toBe(201);
            expect((await walletOf())!.balance).toBe(10_000 + THRESHOLD);
        });
        it('a conferência (reconciliação) não acusa nada nos créditos feitos', async () => {
            const f = (await runReconciliation()).filter((x) => x.code.startsWith('CREDITO_MANUAL') && x.count > 0);
            expect(f).toEqual([]);
        });
    });

    describe('conta da Correct sem saldo', () => {
        it('recusa e não grava nada (nem o crédito, nem extrato, nem saldo)', async () => {
            await setCorrect(9_999);
            const before = await prismaClient.manualCredit.count();
            const wallet = (await walletOf())!.balance;
            const res = await credit(t1, ok({ amount_cents: 10_000 }));
            expect(res.status).toBe(400);
            expect(res.body.error).toContain('insuficiente');
            expect(await prismaClient.manualCredit.count()).toBe(before);
            expect((await walletOf())!.balance).toBe(wallet);
            expect(await correctBalance()).toBe(9_999);
        });
        it('dois créditos simultâneos com saldo para só um: um passa, o outro é recusado, e a conta nunca fica negativa', async () => {
            await setCorrect(15_000);
            const [a, b] = await Promise.all([credit(t1, ok({ amount_cents: 10_000 })), credit(t2, ok({ amount_cents: 10_000 }))]);
            expect([a.status, b.status].sort()).toEqual([201, 400]);
            expect(await correctBalance()).toBe(5_000);
        });
    });

    describe('acima do teto: precisa de um segundo administrador', () => {
        let pending: string;
        beforeAll(async () => { await setCorrect(5_000_000); });

        it('fica aguardando aprovação e NÃO movimenta dinheiro', async () => {
            const wallet = (await walletOf())!.balance;
            const res = await credit(t1, ok({ amount_cents: THRESHOLD + 1, reason: 'PARTNER_PAYMENT' }));
            expect(res.status).toBe(202);
            expect(res.body.status).toBe('PENDING_APPROVAL');
            pending = res.body.uuid;
            expect((await walletOf())!.balance).toBe(wallet);
            expect(await correctBalance()).toBe(5_000_000);
            expect(await prismaClient.userItemHistory.count({ where: { related_manual_credit_uuid: pending } })).toBe(0);
        });
        it('quem pediu não pode aprovar o próprio crédito (403)', async () => {
            expect((await request(app).post(`/admin/manual-credits/${pending}/approve`).set(auth(t1))).status).toBe(403);
            expect((await prismaClient.manualCredit.findUniqueOrThrow({ where: { uuid: pending } })).status).toBe('PENDING_APPROVAL');
        });
        it('vendedor não aprova (403); crédito inexistente 404', async () => {
            expect((await request(app).post(`/admin/manual-credits/${pending}/approve`).set(auth(ts))).status).toBe(403);
            expect((await request(app).post(`/admin/manual-credits/${uuidV4()}/approve`).set(auth(t2))).status).toBe(404);
        });
        it('outro administrador aprova: o dinheiro se move, com extrato nos dois lados, e só uma vez (aprovações simultâneas)', async () => {
            const wallet = (await walletOf())!.balance;
            const [a, b] = await Promise.all([request(app).post(`/admin/manual-credits/${pending}/approve`).set(auth(t2)), request(app).post(`/admin/manual-credits/${pending}/approve`).set(auth(t2))]);
            expect([a.status, b.status].sort()).toEqual([200, 400]);
            expect((await walletOf())!.balance).toBe(wallet + THRESHOLD + 1);
            expect(await correctBalance()).toBe(5_000_000 - (THRESHOLD + 1));
            expect(await prismaClient.userItemHistory.count({ where: { related_manual_credit_uuid: pending } })).toBe(1);
            expect(await prismaClient.correctAccountHistory.count({ where: { related_manual_credit_uuid: pending } })).toBe(1);
            const row = await prismaClient.manualCredit.findUniqueOrThrow({ where: { uuid: pending } });
            expect(row).toMatchObject({ status: 'COMPLETED', created_by: ids.admin1, decided_by: ids.admin2 });
        });
        it('na aprovação a conta da Correct também precisa ter saldo (tudo é desfeito se não tiver)', async () => {
            const res = await credit(t1, ok({ amount_cents: THRESHOLD + 5 }));
            await setCorrect(100);
            const approve = await request(app).post(`/admin/manual-credits/${res.body.uuid}/approve`).set(auth(t2));
            expect(approve.status).toBe(400);
            expect((await prismaClient.manualCredit.findUniqueOrThrow({ where: { uuid: res.body.uuid } })).status).toBe('PENDING_APPROVAL');
            expect(await correctBalance()).toBe(100);
        });
        it('recusar: exige motivo, não movimenta dinheiro e não dá para decidir de novo', async () => {
            await setCorrect(5_000_000);
            const res = await credit(t1, ok({ amount_cents: THRESHOLD + 10 }));
            const wallet = (await walletOf())!.balance;
            expect((await request(app).post(`/admin/manual-credits/${res.body.uuid}/reject`).set(auth(t2)).send({ reason: 'x' })).status).toBe(400);
            const rej = await request(app).post(`/admin/manual-credits/${res.body.uuid}/reject`).set(auth(t2)).send({ reason: 'Valor não confere com o contrato' });
            expect(rej.status).toBe(200);
            expect(rej.body).toMatchObject({ status: 'REJECTED', reject_reason: 'Valor não confere com o contrato', decided_by: ids.admin2 });
            expect((await walletOf())!.balance).toBe(wallet);
            expect((await request(app).post(`/admin/manual-credits/${res.body.uuid}/approve`).set(auth(t2))).status).toBe(400);
            expect((await request(app).post(`/admin/manual-credits/${res.body.uuid}/reject`).set(auth(t2)).send({ reason: 'outra vez, sem efeito' })).status).toBe(400);
        });
    });

    describe('consulta e relatório mensal', () => {
        it('lista com filtro de status, com nomes de quem pediu e do usuário', async () => {
            const res = await request(app).get('/admin/manual-credits?status=COMPLETED').set(auth(t1));
            expect(res.status).toBe(200);
            expect(res.body.data.length).toBeGreaterThan(0);
            expect(res.body.data.every((c: any) => c.status === 'COMPLETED')).toBe(true);
            expect(res.body.data.every((c: any) => c.created_by_me === (c.created_by === ids.admin1))).toBe(true);
            expect((await request(app).get('/admin/manual-credits').set(auth(t2))).body.data.every((c: any) => c.created_by_me === (c.created_by === ids.admin2))).toBe(true);
            expect(res.body.data[0]).toMatchObject({ created_by_name: expect.any(String), user_name: expect.stringContaining('Usuário') });
            expect((await request(app).get('/admin/manual-credits?status=XYZ').set(auth(t1))).status).toBe(400);
        });
        it('relatório do mês: total e quebra por administrador; CSV; mês inválido 400', async () => {
            const m = new Date().toISOString().slice(0, 7);
            const res = await request(app).get(`/admin/manual-credits/report?month=${m}`).set(auth(t1));
            expect(res.status).toBe(200);
            const completed = await prismaClient.manualCredit.findMany({ where: { status: 'COMPLETED' } });
            expect(res.body.total_count).toBe(completed.length);
            expect(res.body.total_cents).toBe(completed.reduce((s, c) => s + c.amount, 0));
            expect(res.body.by_admin.reduce((s: number, a: any) => s + a.total_cents, 0)).toBe(res.body.total_cents);
            const csv = await request(app).get(`/admin/manual-credits/report?month=${m}&format=csv`).set(auth(t1));
            expect(csv.status).toBe(200);
            expect(csv.headers['content-type']).toContain('text/csv');
            expect(csv.text).toContain('Administrador');
            expect((await request(app).get('/admin/manual-credits/report?month=2026-13').set(auth(t1))).status).toBe(400);
        });
    });

    describe('conferência (reconciliação)', () => {
        it('acusa um crédito concluído cujo extrato não bate', async () => {
            const c = await prismaClient.manualCredit.findFirstOrThrow({ where: { status: 'COMPLETED' } });
            await prismaClient.userItemHistory.updateMany({ where: { related_manual_credit_uuid: c.uuid }, data: { amount: c.amount + 1 } });
            const f = (await runReconciliation()).find((x) => x.code === 'CREDITO_MANUAL_SEM_EXTRATO_COMPLETO');
            expect(f && f.count).toBeGreaterThanOrEqual(1);
        });
    });
});
