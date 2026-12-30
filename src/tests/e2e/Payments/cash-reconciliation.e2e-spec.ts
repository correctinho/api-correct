import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { computeExpectedBalance } from '../../../modules/CashReconciliation/domain/expected-balance';
import { todayBrt } from '../../../modules/CashReconciliation/application/cash-reconciliation.usecases';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Conferência de caixa: o financeiro digita o saldo do banco e o sistema compara com o saldo esperado.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const day = (d: Date) => d.toISOString().slice(0, 10);

describe('E2E - Conferência diária de caixa', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), user: uuidV4(), preItem: uuidV4(), posItem: uuidV4(), walletItem: uuidV4(), wallet: uuidV4(), posWallet: uuidV4() };
    let ta: string; let ts: string; let biz: string; let slack: jest.SpyInstance;
    const post = (token: string | null, body: any) => request(app).post('/admin/cash-reconciliations').set(token ? auth(token) : {}).send(body);
    // Números conhecidos (centavos). Esperado = 100.000 + 30.000 + 800 + 2.000 + 500 - (20.000 + 20.000) = 93.300
    const EXPECTED = 93_300;

    beforeAll(async () => {
        const mk = (uuid: string, name: string, isAdmin: boolean) => prismaClient.correctAdmin.create({ data: { uuid, name, userName: `${name}-${uuid.slice(0, 6)}`, email: `${name}-${uuid}@c.com`, password: 'h', isAdmin } });
        await mk(ids.admin, 'Ana', true); await mk(ids.seller, 'Vend', false);
        ta = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'x' } as any);
        ts = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'x' } as any);
        const t = new Date().toISOString();
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Usuário Caixa', date_of_birth: '01/01/1990', status: 'active' } as any });
        await prismaClient.item.create({ data: { uuid: ids.preItem, name: 'Correct', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: t } as any });
        await prismaClient.item.create({ data: { uuid: ids.posItem, name: 'Pós', description: 'x', item_type: 'programa', item_category: 'pos_pago', created_at: t } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.wallet, user_info_uuid: ids.user, item_uuid: ids.preItem, item_name: 'Correct', balance: 100_000, status: 'active' } as any });
        // Pós-pago: limite 50.000, saldo 30.000 => consumo do ciclo 20.000 (não é dinheiro no banco)
        await prismaClient.userItem.create({ data: { uuid: ids.posWallet, user_info_uuid: ids.user, item_uuid: ids.posItem, item_name: 'Pós', balance: 30_000, cycle_limit: 50_000, status: 'active' } as any });
        // Pós-pago INATIVO (nunca ativado): saldo 0 e limite cadastrado não é consumo, não pode entrar na conta
        await prismaClient.userItem.create({ data: { uuid: uuidV4(), user_info_uuid: ids.user, item_uuid: ids.posItem, item_name: 'Pós', balance: 0, cycle_limit: 7_000, status: 'inactive' } as any });
        biz = (await createTestBusinessInfo({ status: 'active', business_type: 'comercio', fantasy_name: 'Loja Caixa' })).uuid;
        await prismaClient.businessAccount.create({ data: { balance: 30_000, business_info_uuid: biz, status: 'active', created_at: t } as any });
        await prismaClient.partnerCredit.create({ data: { business_account_uuid: uuidV4(), original_transaction_uuid: uuidV4(), balance: 1_000, spent_amount: 200, status: 'PENDING', availability_date: new Date(Date.now() + 86_400_000) } });
        await prismaClient.partnerCredit.create({ data: { business_account_uuid: uuidV4(), original_transaction_uuid: uuidV4(), balance: 5_000, spent_amount: 0, status: 'SETTLED', availability_date: new Date() } }); // não conta
        const acc = (await prismaClient.correctAccount.findFirst()) ?? (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: t } }));
        await prismaClient.correctAccount.update({ where: { uuid: acc.uuid }, data: { balance: 2_000 } });
        await prismaClient.walletWithdrawal.create({ data: { user_info_uuid: ids.user, user_item_uuid: ids.wallet, amount: 500, pix_key_type: 'CPF', pix_key: '52998224725', status: 'REQUESTED', due_at: new Date(Date.now() + 86_400_000) } });
        await prismaClient.walletWithdrawal.create({ data: { user_info_uuid: ids.user, user_item_uuid: ids.wallet, amount: 9_999, pix_key_type: 'CPF', pix_key: '52998224725', status: 'PAID', due_at: new Date(), proof_path: 'x' } }); // não conta
        const inv = (status: any, total: number, ref: string) => prismaClient.employerInvoice.create({ data: { business_info_uuid: biz, reference_month: ref, cycle_start_date: new Date(), cycle_end_date: new Date(), due_date: new Date(), total_amount: total, status } });
        await inv('PENDING', 15_000, '01/2026'); await inv('OVERDUE', 5_000, '02/2026'); await inv('PAID', 99_999, '03/2026'); await inv('CANCELED', 88_888, '04/2026'); // só as duas primeiras contam
        slack = jest.spyOn(AxiosSlackProvider.prototype, 'sendMessage').mockResolvedValue(undefined);
    });

    beforeEach(() => { jest.clearAllMocks(); });

    afterAll(async () => {
        jest.restoreAllMocks();
        await prismaClient.cashReconciliation.deleteMany({});
        await prismaClient.walletWithdrawal.deleteMany({});
        await prismaClient.employerInvoice.deleteMany({ where: { business_info_uuid: biz } });
        await prismaClient.partnerCredit.deleteMany({});
        await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: biz } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.preItem, ids.posItem] } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    it('saldo esperado: soma cada parcela e ignora o que não é dinheiro no banco', async () => {
        const b = await computeExpectedBalance(prismaClient as any);
        expect(b).toMatchObject({
            user_wallets: 100_000, partner_accounts: 30_000, partner_credits_pending: 800, correct_account: 2_000,
            withdrawals_in_transit: 500, orders_in_custody: 0, employers_open_invoices: 20_000, employers_cycle_usage: 20_000,
            employers_receivable: 40_000, expected_balance: EXPECTED,
        });
    });

    describe('acesso e validações', () => {
        it('sem login 401; vendedor (não administrador) 403', async () => {
            expect((await post(null, { bank_balance_cents: 1 })).status).toBe(401);
            expect((await post(ts, { bank_balance_cents: 1 })).status).toBe(403);
            expect((await request(app).get('/admin/cash-reconciliations').set(auth(ts))).status).toBe(403);
            expect((await request(app).post(`/admin/cash-reconciliations/${uuidV4()}/explain`).set(auth(ts)).send({ note: 'x'.repeat(12) })).status).toBe(403);
        });
        it.each([[-1], [10.5], ['100'], [null], [undefined], [100_000_000_001]])('saldo do banco inválido (%p) é recusado e nada é gravado', async (bad) => {
            expect((await post(ta, { bank_balance_cents: bad })).status).toBe(400);
            expect(await prismaClient.cashReconciliation.count()).toBe(0);
        });
        it('data inválida, inexistente ou no futuro é recusada', async () => {
            const tomorrow = new Date(todayBrt(new Date()).getTime() + 86_400_000);
            for (const d of ['2026-13-40', '2026-02-30', 'ontem', day(tomorrow)]) {
                expect((await post(ta, { bank_balance_cents: EXPECTED, reference_date: d })).status).toBe(400);
            }
            expect(await prismaClient.cashReconciliation.count()).toBe(0);
        });
    });

    describe('conferência', () => {
        let diffUuid: string; let okUuid: string;
        it('saldo igual ao esperado: fecha (diferença zero), guarda as parcelas e não avisa o Slack', async () => {
            const r = await post(ta, { bank_balance_cents: EXPECTED });
            expect(r.status).toBe(201);
            expect(r.body).toMatchObject({ status: 'OK', difference_cents: 0, bank_balance_cents: EXPECTED, expected_balance_cents: EXPECTED, coverage_cents: 2_000, checked_by: ids.admin, reference_date: day(todayBrt(new Date())) });
            expect(r.body.breakdown).toMatchObject({ user_wallets: 100_000, employers_receivable: 40_000 });
            expect(slack).not.toHaveBeenCalled();
            okUuid = r.body.uuid;
        });
        it('saldo diferente: registra a diferença (banco - esperado) e avisa o Slack', async () => {
            const r = await post(ta, { bank_balance_cents: EXPECTED + 1_000, reference_date: day(new Date(todayBrt(new Date()).getTime() - 86_400_000)) });
            expect(r.status).toBe(201);
            expect(r.body).toMatchObject({ status: 'DIFFERENCE', difference_cents: 1_000 });
            expect(r.body.coverage_cents).toBe(3_000); // banco 94.300 - (93.300 - 2.000 da conta Correct)
            expect(slack).toHaveBeenCalledTimes(1);
            expect(slack.mock.calls[0][1]).toContain('diferença');
            expect(slack.mock.calls[0][1]).not.toContain('NÃO COBRE');
            diffUuid = r.body.uuid;
            const falta = await post(ta, { bank_balance_cents: EXPECTED - 2_500 });
            expect(falta.body).toMatchObject({ status: 'DIFFERENCE', difference_cents: -2_500, coverage_cents: -500 }); // 90.800 - 91.300
            expect(slack.mock.calls[1][1]).toContain('NÃO COBRE');
            expect(String(slack.mock.calls[1][1]).replace(/\s/g, ' ')).toContain('faltam R$ 5,00');
            await prismaClient.cashReconciliation.deleteMany({ where: { uuid: falta.body.uuid } });
        });
        it('cobertura negativa avisa o Slack mesmo sem diferença (conta Correct negativa)', async () => {
            const acc = (await prismaClient.correctAccount.findFirst())!;
            await prismaClient.correctAccount.update({ where: { uuid: acc.uuid }, data: { balance: -1_000 } });
            slack.mockClear();
            const exp = EXPECTED - 3_000; // conta Correct foi de 2.000 para -1.000
            const r = await post(ta, { bank_balance_cents: exp });
            expect(r.body).toMatchObject({ status: 'OK', difference_cents: 0, coverage_cents: -1_000 });
            expect(slack).toHaveBeenCalledTimes(1);
            expect(slack.mock.calls[0][1]).toContain('NÃO COBRE');
            await prismaClient.correctAccount.update({ where: { uuid: acc.uuid }, data: { balance: 2_000 } });
        });
        it('o saldo esperado é recalculado a cada conferência (reflete mudanças no sistema)', async () => {
            await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: 101_000 } });
            const r = await post(ta, { bank_balance_cents: EXPECTED + 1_000 });
            expect(r.body).toMatchObject({ status: 'OK', difference_cents: 0, expected_balance_cents: EXPECTED + 1_000 });
            await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: 100_000 } });
        });
        it('explicar a diferença: exige texto, vale uma vez e não se aplica a conferência que fechou', async () => {
            const url = (u: string) => `/admin/cash-reconciliations/${u}/explain`;
            expect((await request(app).post(url(diffUuid)).set(auth(ta)).send({ note: 'curto' })).status).toBe(400);
            const ok = await request(app).post(url(diffUuid)).set(auth(ta)).send({ note: 'Tarifa bancária do mês ainda não lançada' });
            expect(ok.status).toBe(200);
            expect(ok.body).toMatchObject({ status: 'EXPLAINED', note: 'Tarifa bancária do mês ainda não lançada', explained_by_name: 'Ana' });
            expect((await request(app).post(url(diffUuid)).set(auth(ta)).send({ note: 'Outra explicação qualquer' })).status).toBe(400);
            expect((await request(app).post(url(okUuid)).set(auth(ta)).send({ note: 'Explicação desnecessária' })).status).toBe(400);
            expect((await request(app).post(url(uuidV4())).set(auth(ta)).send({ note: 'Explicação qualquer aqui' })).status).toBe(404);
        });
        it('histórico: lista do mais recente para o mais antigo, com nome de quem conferiu e se hoje já foi conferido', async () => {
            const r = await request(app).get('/admin/cash-reconciliations').set(auth(ta));
            expect(r.status).toBe(200);
            expect(r.body.today).toEqual({ date: day(todayBrt(new Date())), done: true });
            expect(r.body.data.length).toBeGreaterThanOrEqual(4);
            expect(r.body.data[0]).toMatchObject({ checked_by_name: 'Ana' });
            const dates = r.body.data.map((c: any) => c.reference_date);
            expect([...dates].sort().reverse()).toEqual(dates);
        });
        it('hoje ainda não conferido: done = false', async () => {
            await prismaClient.cashReconciliation.deleteMany({});
            const r = await request(app).get('/admin/cash-reconciliations').set(auth(ta));
            expect(r.body.today.done).toBe(false);
            expect(r.body.data).toEqual([]);
        });
    });
});
