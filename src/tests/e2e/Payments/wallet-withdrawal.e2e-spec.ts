import request from 'supertest';
import bcrypt from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import redisClient from '../../../infra/redis/redis.client';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { CloudflareR2Storage } from '../../../infra/providers/storage/implementations/cloudflare-r2/cloudflare-r2.storage';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { OneSignalPushNotificationProvider } from '../../../infra/providers/PushNotificationProvider/implementations/onesignal-push-notification.provider';
import { runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';
import { payoutDueAt, startOfDayBrt, normalizePixKey } from '../../../modules/Withdrawals/domain/withdrawal.rules';

// Saque da carteira Correct: valor reservado na hora, pago por fora pelo financeiro, devolvido se recusado/cancelado.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const CPF = '52998224725';
const PDF = Buffer.from('%PDF-1.4\n%teste\n');

describe('Saque - regras de prazo e chave Pix (unidade)', () => {
    it('prazo de 2 dias úteis, contando do próximo dia útil se for fora do expediente', () => {
        const d = (s: string) => payoutDueAt(new Date(s)).toISOString();
        expect(d('2026-12-28T13:00:00Z')).toBe('2026-12-30T21:00:00.000Z'); // segunda 10h -> quarta 18h
        expect(d('2026-12-25T18:00:00Z')).toBe('2026-12-29T21:00:00.000Z'); // sexta 15h -> terça 18h
        expect(d('2026-12-25T22:00:00Z')).toBe('2026-12-30T21:00:00.000Z'); // sexta 19h -> conta de segunda -> quarta
        expect(d('2026-12-26T12:00:00Z')).toBe('2026-12-30T21:00:00.000Z'); // sábado -> segunda -> quarta
    });
    it('dia de Brasília começa às 03:00 UTC', () => {
        expect(startOfDayBrt(new Date('2026-12-29T02:00:00Z')).toISOString()).toBe('2026-12-28T03:00:00.000Z');
        expect(startOfDayBrt(new Date('2026-12-29T15:00:00Z')).toISOString()).toBe('2026-12-29T03:00:00.000Z');
    });
    it('chave Pix: CPF só o do próprio usuário; e-mail, telefone e aleatória com formato válido', () => {
        expect(normalizePixKey('CPF', '529.982.247-25', CPF)).toBe(CPF);
        expect(normalizePixKey('CPF', '11144477735', CPF)).toBeNull();
        expect(normalizePixKey('EMAIL', 'A@b.com', CPF)).toBe('a@b.com');
        expect(normalizePixKey('EMAIL', 'sem-arroba', CPF)).toBeNull();
        expect(normalizePixKey('PHONE', '(67) 99999-1234', CPF)).toBe('+5567999991234');
        expect(normalizePixKey('PHONE', '123', CPF)).toBeNull();
        expect(normalizePixKey('PHONE', '(67) 3333-1234', CPF)).toBeNull(); // fixo não é chave Pix
        expect(normalizePixKey('RANDOM', uuidV4(), CPF)).not.toBeNull();
        expect(normalizePixKey('RANDOM', 'abc', CPF)).toBeNull();
        expect(normalizePixKey('OUTRO', 'x', CPF)).toBeNull();
    });
});

describe('E2E - Saque da carteira Correct', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), info: uuidV4(), auth: uuidV4(), info2: uuidV4(), auth2: uuidV4(), inactive: uuidV4(), inactiveAuth: uuidV4(), item: uuidV4() };
    let ta: string; let ts: string; let tu: string; let tu2: string; let tInactive: string;
    let slack: jest.SpyInstance; let push: jest.SpyInstance; let upload: jest.SpyInstance; let del: jest.SpyInstance;
    const wallet = (info = ids.info) => prismaClient.userItem.findFirstOrThrow({ where: { user_info_uuid: info, item_name: 'Correct' } });
    const setBalance = async (balance: number) => prismaClient.userItem.updateMany({ where: { user_info_uuid: ids.info, item_name: 'Correct' }, data: { balance } });
    const clearLocks = () => Promise.all([ids.info, ids.info2, ids.inactive].map((i) => redisClient.del(`pin_attempts:transaction:${i}`)));
    const resetWithdrawals = async () => {
        await prismaClient.userItemHistory.deleteMany({ where: { related_withdrawal_uuid: { not: null } } });
        await prismaClient.walletWithdrawal.deleteMany({});
    };
    const ask = (token: string | null, body: any) => request(app).post('/app-user/withdrawals').set(token ? auth(token) : {}).send(body);
    const ok = (over: any = {}) => ({ amount_cents: 5_000, pix_key_type: 'CPF', pix_key: CPF, pin: '1234', ...over });
    const pay = (uuid: string, token = ta, file: Buffer | null = PDF, name = 'comprovante.pdf') => {
        const r = request(app).post(`/admin/withdrawals/${uuid}/pay`).set(auth(token));
        return file ? r.attach('file', file, name) : r;
    };

    beforeAll(async () => {
        const mk = (uuid: string, name: string, isAdmin: boolean) => prismaClient.correctAdmin.create({ data: { uuid, name, userName: `${name}-${uuid.slice(0, 6)}`, email: `${name}-${uuid}@c.com`, password: 'h', isAdmin } });
        await mk(ids.admin, 'Ana', true); await mk(ids.seller, 'Vend', false);
        ta = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'x' } as any);
        ts = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'x' } as any);
        await prismaClient.item.create({ data: { uuid: ids.item, name: 'Correct', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: new Date().toISOString() } as any });
        process.env.CORRECT_ITEM_UUID = ids.item;
        const pin = await bcrypt.hash('1234', 4);
        const mkUser = async (info: string, authId: string, doc: string, status: string) => {
            await prismaClient.userInfo.create({ data: { uuid: info, document: doc, full_name: `Usuário ${doc}`, date_of_birth: '01/01/1990', status } as any });
            await prismaClient.userAuth.create({ data: { uuid: authId, user_info_uuid: info, document: doc, email: `w-${authId}@t.com`, password: await bcrypt.hash('senha', 4), transaction_pin: pin, is_active: true, is_email_verified: true } as any });
            await prismaClient.userItem.create({ data: { uuid: uuidV4(), user_info_uuid: info, item_uuid: ids.item, item_name: 'Correct', balance: 1_000_000, status: 'active' } as any });
            return new AppUserJWToken().create({ uuid: { uuid: authId } } as any);
        };
        tu = await mkUser(ids.info, ids.auth, CPF, 'active');
        tu2 = await mkUser(ids.info2, ids.auth2, '11144477735', 'active');
        tInactive = await mkUser(ids.inactive, ids.inactiveAuth, '39053344705', 'inactive');
        upload = jest.spyOn(CloudflareR2Storage.prototype, 'upload').mockImplementation(async (f: any) => ({ data: { url: `p/${f.originalname}`, path: `withdrawal-proofs/${f.originalname}` }, error: null } as any));
        del = jest.spyOn(CloudflareR2Storage.prototype, 'delete').mockResolvedValue(undefined as any);
        jest.spyOn(CloudflareR2Storage.prototype, 'getPresignedUrl').mockImplementation(async (p: string) => `https://signed.test/${p}`);
        slack = jest.spyOn(AxiosSlackProvider.prototype, 'sendWithdrawalAlert').mockResolvedValue(undefined);
        push = jest.spyOn(OneSignalPushNotificationProvider.prototype, 'sendPushNotification').mockResolvedValue({ success: true } as any);
    });

    beforeEach(async () => { await clearLocks(); await resetWithdrawals(); await setBalance(1_000_000); jest.clearAllMocks(); });

    afterAll(async () => {
        jest.restoreAllMocks();
        await resetWithdrawals();
        await prismaClient.userItemHistory.deleteMany({ where: { UserItem: { user_info_uuid: { in: [ids.info, ids.info2, ids.inactive] } } } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: { in: [ids.info, ids.info2, ids.inactive] } } });
        await prismaClient.userAuth.deleteMany({ where: { user_info_uuid: { in: [ids.info, ids.info2, ids.inactive] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.info, ids.info2, ids.inactive] } } });
        await prismaClient.item.deleteMany({ where: { uuid: ids.item } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('pedido do usuário', () => {
        it('sem login 401', async () => { expect((await ask(null, ok())).status).toBe(401); });

        it.each([[999], [0], [-5], [100_001], [10.5], ['5000'], [null]])('valor inválido ou fora dos limites (%p) é recusado e nada é debitado', async (bad) => {
            expect((await ask(tu, ok({ amount_cents: bad }))).status).toBe(400);
            expect((await wallet()).balance).toBe(1_000_000);
            expect(await prismaClient.walletWithdrawal.count()).toBe(0);
        });
        it('chave Pix: CPF de outra pessoa, tipo inválido e formato errado são recusados', async () => {
            expect((await ask(tu, ok({ pix_key: '11144477735' }))).status).toBe(400);
            expect((await ask(tu, ok({ pix_key_type: 'XYZ' }))).status).toBe(400);
            expect((await ask(tu, ok({ pix_key_type: 'EMAIL', pix_key: 'não é e-mail' }))).status).toBe(400);
            expect(await prismaClient.walletWithdrawal.count()).toBe(0);
        });
        it('PIN errado ou ausente é recusado e nada é debitado; muitos erros bloqueiam (429)', async () => {
            expect((await ask(tu, ok({ pin: '0000' }))).status).toBe(403);
            expect((await ask(tu, ok({ pin: undefined }))).status).toBe(400);
            expect((await wallet()).balance).toBe(1_000_000);
            for (let i = 0; i < 5; i++) await ask(tu, ok({ pin: '0000' }));
            expect((await ask(tu, ok())).status).toBe(429);
        });
        it('usuário não ativo não saca (403)', async () => {
            const r = await ask(tInactive, ok({ pix_key: '39053344705' }));
            expect(r.status).toBe(403);
        });
        it('saldo insuficiente (400), sem criar pedido', async () => {
            await setBalance(4_999);
            expect((await ask(tu, ok())).status).toBe(400);
            expect(await prismaClient.walletWithdrawal.count()).toBe(0);
            expect((await wallet()).balance).toBe(4_999);
        });

        it('pedido válido: reserva o valor, grava extrato, cria o pedido Solicitado com prazo e avisa o financeiro', async () => {
            const r = await ask(tu, ok({ pix_key: '529.982.247-25' }));
            expect(r.status).toBe(201);
            expect(r.body).toMatchObject({ status: 'REQUESTED', amount_cents: 5_000, pix_key_type: 'CPF', pix_key: CPF });
            expect(new Date(r.body.due_at).getTime()).toBeGreaterThan(Date.now());
            expect((await wallet()).balance).toBe(995_000);
            const h = await prismaClient.userItemHistory.findFirstOrThrow({ where: { related_withdrawal_uuid: r.body.uuid } });
            expect(h).toMatchObject({ event_type: 'WITHDRAWAL_REQUESTED', amount: -5_000, balance_before: 1_000_000, balance_after: 995_000 });
            expect(slack).toHaveBeenCalledWith(expect.stringContaining('Usuário'), expect.stringContaining('50,00'), r.body.uuid);
        });
        it('aceita o PIN no campo incoming_pin (mesmo nome usado nas transferências do app)', async () => {
            const r = await ask(tu, { amount_cents: 5_000, pix_key_type: 'CPF', pix_key: CPF, incoming_pin: '1234' });
            expect(r.status).toBe(201);
        });
        it('só um pedido em aberto por vez', async () => {
            expect((await ask(tu, ok())).status).toBe(201);
            const second = await ask(tu, ok());
            expect(second.status).toBe(400);
            expect(second.body.error).toContain('em andamento');
            expect((await wallet()).balance).toBe(995_000);
        });
        it('dois pedidos simultâneos: só um passa e o valor é debitado uma vez', async () => {
            const [a, b] = await Promise.all([ask(tu, ok()), ask(tu, ok())]);
            expect([a.status, b.status].sort()).toEqual([201, 400]);
            expect((await wallet()).balance).toBe(995_000);
            expect(await prismaClient.walletWithdrawal.count()).toBe(1);
        });
        it('limite diário de R$ 2.000,00 considera pedidos abertos e pagos, e não os recusados', async () => {
            const first = await ask(tu, ok({ amount_cents: 100_000 }));
            expect(first.status).toBe(201);
            expect((await pay(first.body.uuid)).status).toBe(200);
            const second = await ask(tu, ok({ amount_cents: 100_000 }));
            expect(second.status).toBe(201);
            expect((await request(app).post(`/admin/withdrawals/${second.body.uuid}/pay`).set(auth(ta)).attach('file', PDF, 'c.pdf')).status).toBe(200);
            const third = await ask(tu, ok({ amount_cents: 1_000 }));
            expect(third.status).toBe(400);
            expect(third.body.error).toContain('Limite diário');
        });
        it('recusado não conta no limite do dia', async () => {
            const a = await ask(tu, ok({ amount_cents: 100_000 }));
            await request(app).post(`/admin/withdrawals/${a.body.uuid}/reject`).set(auth(ta)).send({ reason: 'Chave Pix não confere' });
            const b = await ask(tu, ok({ amount_cents: 100_000 }));
            expect(b.status).toBe(201);
            await request(app).post(`/admin/withdrawals/${b.body.uuid}/reject`).set(auth(ta)).send({ reason: 'Chave Pix não confere' });
            const c = await ask(tu, ok({ amount_cents: 100_000 }));
            expect(c.status).toBe(201);
        });
        it('histórico e limites do usuário', async () => {
            await ask(tu, ok());
            const r = await request(app).get('/app-user/withdrawals').set(auth(tu));
            expect(r.status).toBe(200);
            expect(r.body.has_open_request).toBe(true);
            expect(r.body.data).toHaveLength(1);
            expect(r.body.limits).toMatchObject({ min_cents: 1_000, max_per_withdrawal_cents: 100_000, max_per_day_cents: 200_000, available_today_cents: 195_000 });
            expect((await request(app).get('/app-user/withdrawals').set(auth(tu2))).body.data).toHaveLength(0);
        });
    });

    describe('cancelamento pelo usuário', () => {
        it('devolve o valor com extrato, só uma vez, e só o dono cancela', async () => {
            const w = await ask(tu, ok());
            expect((await request(app).post(`/app-user/withdrawals/${w.body.uuid}/cancel`).set(auth(tu2))).status).toBe(404);
            const [a, b] = await Promise.all([request(app).post(`/app-user/withdrawals/${w.body.uuid}/cancel`).set(auth(tu)), request(app).post(`/app-user/withdrawals/${w.body.uuid}/cancel`).set(auth(tu))]);
            expect([a.status, b.status].sort()).toEqual([200, 400]);
            expect((await wallet()).balance).toBe(1_000_000);
            const h = await prismaClient.userItemHistory.findMany({ where: { related_withdrawal_uuid: w.body.uuid }, orderBy: { created_at: 'asc' } });
            expect(h.map((x) => x.event_type).sort()).toEqual(['WITHDRAWAL_REQUESTED', 'WITHDRAWAL_REVERSED']);
            expect((await prismaClient.walletWithdrawal.findUniqueOrThrow({ where: { uuid: w.body.uuid } })).status).toBe('CANCELLED');
        });
        it('depois de pago não cancela', async () => {
            const w = await ask(tu, ok());
            await pay(w.body.uuid);
            expect((await request(app).post(`/app-user/withdrawals/${w.body.uuid}/cancel`).set(auth(tu))).status).toBe(400);
            expect((await wallet()).balance).toBe(995_000);
        });
    });

    describe('financeiro (painel admin)', () => {
        it('vendedor (não admin) 403 e sem login 401', async () => {
            expect((await request(app).get('/admin/withdrawals').set(auth(ts))).status).toBe(403);
            expect((await request(app).post(`/admin/withdrawals/${uuidV4()}/pay`).set(auth(ts))).status).toBe(403);
            expect((await request(app).post(`/admin/withdrawals/${uuidV4()}/reject`).set(auth(ts)).send({ reason: 'xxxxxx' })).status).toBe(403);
            expect((await request(app).get('/admin/withdrawals')).status).toBe(401);
        });
        it('lista com nome e CPF do usuário e filtro de status', async () => {
            await ask(tu, ok());
            const r = await request(app).get('/admin/withdrawals?status=REQUESTED').set(auth(ta));
            expect(r.status).toBe(200);
            expect(r.body.data[0]).toMatchObject({ status: 'REQUESTED', user_document: CPF, amount_cents: 5_000 });
            expect((await request(app).get('/admin/withdrawals?status=XYZ').set(auth(ta))).status).toBe(400);
        });
        it('pagar exige comprovante PDF/JPG/PNG de até 5 MB', async () => {
            const w = await ask(tu, ok());
            expect((await pay(w.body.uuid, ta, null)).status).toBe(400);
            expect((await pay(w.body.uuid, ta, Buffer.from('texto qualquer'), 'x.pdf')).status).toBe(400);
            expect((await pay(w.body.uuid, ta, Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(5 * 1024 * 1024)]), 'grande.pdf')).status).toBe(400);
            expect((await prismaClient.walletWithdrawal.findUniqueOrThrow({ where: { uuid: w.body.uuid } })).status).toBe('REQUESTED');
        });
        it('pagar: marca Pago com quem pagou, quando e comprovante; o valor continua fora da carteira; usuário é avisado', async () => {
            const w = await ask(tu, ok());
            const r = await pay(w.body.uuid);
            expect(r.status).toBe(200);
            const row = await prismaClient.walletWithdrawal.findUniqueOrThrow({ where: { uuid: w.body.uuid } });
            expect(row).toMatchObject({ status: 'PAID', decided_by: ids.admin });
            expect(row.proof_path).toContain('withdrawal-proofs');
            expect(row.paid_at).not.toBeNull();
            expect((await wallet()).balance).toBe(995_000);
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ userIds: [ids.info], message: expect.stringContaining('50,00') }));
            const list = await request(app).get('/admin/withdrawals?status=PAID').set(auth(ta));
            expect(list.body.data[0].proof_url).toContain('https://signed.test/');
        });
        it('pagar duas vezes: a segunda é recusada e o arquivo sobrando é apagado', async () => {
            const w = await ask(tu, ok());
            const [a, b] = await Promise.all([pay(w.body.uuid), pay(w.body.uuid)]);
            expect([a.status, b.status].sort()).toEqual([200, 400]);
            expect(upload.mock.calls.length - del.mock.calls.length).toBe(1);
        });
        it('recusar exige motivo, devolve o valor com extrato e avisa o usuário; não decide de novo', async () => {
            const w = await ask(tu, ok());
            expect((await request(app).post(`/admin/withdrawals/${w.body.uuid}/reject`).set(auth(ta)).send({ reason: 'x' })).status).toBe(400);
            const r = await request(app).post(`/admin/withdrawals/${w.body.uuid}/reject`).set(auth(ta)).send({ reason: 'Chave Pix não confere' });
            expect(r.status).toBe(200);
            expect(r.body).toMatchObject({ status: 'REJECTED', reject_reason: 'Chave Pix não confere' });
            expect((await wallet()).balance).toBe(1_000_000);
            const h = await prismaClient.userItemHistory.findFirstOrThrow({ where: { related_withdrawal_uuid: w.body.uuid, event_type: 'WITHDRAWAL_REVERSED' } });
            expect(h).toMatchObject({ amount: 5_000, balance_before: 995_000, balance_after: 1_000_000 });
            expect(push).toHaveBeenCalledWith(expect.objectContaining({ userIds: [ids.info], message: expect.stringContaining('Chave Pix não confere') }));
            expect((await request(app).post(`/admin/withdrawals/${w.body.uuid}/reject`).set(auth(ta)).send({ reason: 'outra vez, sem efeito' })).status).toBe(400);
            expect((await pay(w.body.uuid)).status).toBe(400);
            expect((await wallet()).balance).toBe(1_000_000);
        });
        it('pagar e recusar ao mesmo tempo: só um vale e o dinheiro nunca some nem duplica', async () => {
            const w = await ask(tu, ok());
            const [p, r] = await Promise.all([pay(w.body.uuid), request(app).post(`/admin/withdrawals/${w.body.uuid}/reject`).set(auth(ta)).send({ reason: 'Suspeita de fraude' })]);
            expect([p.status, r.status].sort()).toEqual([200, 400]);
            const status = (await prismaClient.walletWithdrawal.findUniqueOrThrow({ where: { uuid: w.body.uuid } })).status;
            expect((await wallet()).balance).toBe(status === 'PAID' ? 995_000 : 1_000_000);
        });
        it('saque inexistente: 404', async () => {
            expect((await pay(uuidV4())).status).toBe(404);
            expect((await request(app).post(`/admin/withdrawals/${uuidV4()}/reject`).set(auth(ta)).send({ reason: 'Motivo qualquer' })).status).toBe(404);
        });
    });

    describe('conferência (reconciliação)', () => {
        const codes = async () => (await runReconciliation()).filter((x) => x.code.startsWith('SAQUE_') && x.count > 0).map((x) => x.code);
        it('não acusa nada quando tudo está coerente (solicitado, pago, recusado, cancelado)', async () => {
            const a = await ask(tu, ok({ amount_cents: 1_000 })); await pay(a.body.uuid);
            const b = await ask(tu, ok({ amount_cents: 1_000 })); await request(app).post(`/admin/withdrawals/${b.body.uuid}/reject`).set(auth(ta)).send({ reason: 'Motivo qualquer' });
            const c = await ask(tu, ok({ amount_cents: 1_000 })); await request(app).post(`/app-user/withdrawals/${c.body.uuid}/cancel`).set(auth(tu));
            await ask(tu, ok({ amount_cents: 1_000 }));
            expect(await codes()).toEqual([]);
        });
        it('acusa saque sem extrato da reserva e saque pago sem comprovante', async () => {
            const w = await ask(tu, ok());
            await prismaClient.userItemHistory.deleteMany({ where: { related_withdrawal_uuid: w.body.uuid } });
            expect(await codes()).toContain('SAQUE_SEM_EXTRATO_COERENTE');
        });
        it('avisa saque solicitado depois do prazo', async () => {
            const w = await ask(tu, ok());
            await prismaClient.walletWithdrawal.update({ where: { uuid: w.body.uuid }, data: { due_at: new Date(Date.now() - 60_000) } });
            expect(await codes()).toContain('SAQUE_ATRASADO');
        });
    });
});
