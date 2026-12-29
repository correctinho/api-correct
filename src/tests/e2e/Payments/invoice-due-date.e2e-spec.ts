import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { MarkOverdueInvoicesJob } from '../../../modules/CronJobs/Invoices/MarkOverdueInvoicesJob';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { debitUserItemGuarded } from '../../../infra/databases/money-guards';

// Vencimento da fatura do empregador: prazo por empresa, ajuste pelo admin e rotina que marca "vencida".
// O vencimento é referência interna (boleto/Pix emitido à mão pode ter outra data): a rotina só marca e avisa.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const now = () => new Date().toISOString();

describe('E2E - Vencimento da fatura do empregador', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), late: uuidV4(), lateB: uuidV4(), future: uuidV4(), paid: uuidV4(), canceled: uuidV4(), rhAdmin: uuidV4(), fin: uuidV4(), mkt: uuidV4(), inactiveFin: uuidV4(), item: uuidV4(), prepaid: uuidV4(), user: uuidV4(), uiPos: uuidV4(), uiPre: uuidV4() };
    const mails: { to: string; subject: string; body: string }[] = [];
    const fakeMail = { sendMail: async (d: any) => { mails.push(d); } };
    const tokens: Record<string, string> = {};
    let employer: string; let store: string;
    let adminToken: string; let sellerToken: string;
    const mk = (uuid: string, status: any, due: string, amount = 10_000, ref = '05/2026') => prismaClient.employerInvoice.create({ data: { uuid, business_info_uuid: employer, reference_month: ref, cycle_start_date: new Date('2026-04-05T04:00:00Z'), cycle_end_date: new Date('2026-05-05T03:59:59Z'), due_date: new Date(due), total_amount: amount, status } });

    beforeAll(async () => {
        employer = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empresa Prazo' })).uuid;
        store = (await createTestBusinessInfo({ status: 'active', business_type: 'comercio', fantasy_name: 'Loja' })).uuid;
        await prismaClient.correctAdmin.create({ data: { uuid: ids.admin, name: 'Adm', userName: `adm-${ids.admin.slice(0, 6)}`, email: `adm-${ids.admin}@c.com`, password: 'h', isAdmin: true } });
        await prismaClient.correctAdmin.create({ data: { uuid: ids.seller, name: 'Vend', userName: `ven-${ids.seller.slice(0, 6)}`, email: `ven-${ids.seller}@c.com`, password: 'h', isAdmin: false } });
        adminToken = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'adm' } as any);
        sellerToken = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'ven' } as any);
        const mkUser = async (uuid: string, name: string, isAdmin: boolean, permissions: string[], status = 'active') => {
            await prismaClient.businessUser.create({ data: { uuid, business_info_uuid: employer, name, user_name: `${name}_${uuid.slice(0, 6)}`, email: `${name}-${uuid}@t.com`, password: 'h', is_admin: isAdmin, permissions, status } as any });
            tokens[name] = new CompanyAdminJWToken().create({ uuid: { uuid }, business_info_uuid: { uuid: employer } } as any);
        };
        await mkUser(ids.rhAdmin, 'rhadmin', true, ['all']);
        await mkUser(ids.fin, 'fin', false, ['finances']);
        await mkUser(ids.mkt, 'mkt', false, ['marketing']);
        await mkUser(ids.inactiveFin, 'inativo', false, ['finances'], 'pending_password');
        await prismaClient.item.create({ data: { uuid: ids.item, name: 'Vale Pós', description: 'x', item_type: 'programa', item_category: 'pos_pago', created_at: now() } as any });
        await prismaClient.item.create({ data: { uuid: ids.prepaid, name: 'Vale Pré', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Colab', date_of_birth: '01/01/1990', email: `c-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        for (const [uuid, item, name] of [[ids.uiPos, ids.item, 'Vale Pós'], [ids.uiPre, ids.prepaid, 'Vale Pré']]) {
            await prismaClient.userItem.create({ data: { uuid, user_info_uuid: ids.user, item_uuid: item, item_name: name, balance: 100_000, status: 'active', business_info_uuid: employer, created_at: now() } as any });
        }
    });

    afterAll(async () => {
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.item, ids.prepaid] } } });
        await prismaClient.businessUser.deleteMany({ where: { business_info_uuid: employer } });
        await prismaClient.employerInvoice.deleteMany({ where: { business_info_uuid: employer } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('prazo por empresa', () => {
        it('empresa nova nasce com 5 dias', async () => {
            expect((await prismaClient.businessInfo.findUnique({ where: { uuid: employer } }))!.invoice_due_days).toBe(5);
        });
        it('sem login 401; vendedor 403', async () => {
            expect((await request(app).patch(`/admin/companies/${employer}/invoice-due-days`).send({ invoice_due_days: 7 })).status).toBe(401);
            expect((await request(app).patch(`/admin/companies/${employer}/invoice-due-days`).set(auth(sellerToken)).send({ invoice_due_days: 7 })).status).toBe(403);
        });
        it('admin define o prazo da empresa', async () => {
            const res = await request(app).patch(`/admin/companies/${employer}/invoice-due-days`).set(auth(adminToken)).send({ invoice_due_days: 10 });
            expect(res.status).toBe(200);
            expect((await prismaClient.businessInfo.findUnique({ where: { uuid: employer } }))!.invoice_due_days).toBe(10);
        });
        it.each([[-1], [91], [2.5], ['5'], [null]])('prazo inválido (%p) é recusado e nada muda', async (bad) => {
            const res = await request(app).patch(`/admin/companies/${employer}/invoice-due-days`).set(auth(adminToken)).send({ invoice_due_days: bad });
            expect(res.status).toBe(400);
            expect((await prismaClient.businessInfo.findUnique({ where: { uuid: employer } }))!.invoice_due_days).toBe(10);
        });
        it('empresa inexistente 404; loja (não empregadora) 400', async () => {
            expect((await request(app).patch(`/admin/companies/${uuidV4()}/invoice-due-days`).set(auth(adminToken)).send({ invoice_due_days: 3 })).status).toBe(404);
            expect((await request(app).patch(`/admin/companies/${store}/invoice-due-days`).set(auth(adminToken)).send({ invoice_due_days: 3 })).status).toBe(400);
        });
    });

    describe('rotina que marca vencida', () => {
        const alerts: any[][] = [];
        const job = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async (items) => { alerts.push(items); } }, fakeMail);
        const NOW = new Date('2026-06-01T12:00:00Z');

        beforeAll(async () => {
            await mk(ids.late, 'PENDING', '2026-05-10T03:59:59Z', 12_345, '05/2026');
            await mk(ids.lateB, 'PENDING', '2026-05-20T03:59:59Z', 5_000, '04/2026');
            await mk(ids.future, 'PENDING', '2026-06-10T03:59:59Z');
            await mk(ids.paid, 'PAID', '2026-05-01T03:59:59Z');
            await mk(ids.canceled, 'CANCELED', '2026-05-01T03:59:59Z');
        });

        it('marca só a pendente com vencimento passado, avisa os admins e não mexe nas demais', async () => {
            const result = await job.execute({ now: NOW });
            expect(result).toEqual({ marked: 2, total_amount_cents: 17_345, reminders_sent: 4 }); // 2 faturas x 2 destinatários (administrador e Financeiro ativos)
            const st = async (u: string) => (await prismaClient.employerInvoice.findUnique({ where: { uuid: u } }))!.status;
            expect(await st(ids.late)).toBe('OVERDUE');
            expect(await st(ids.lateB)).toBe('OVERDUE');
            expect(await st(ids.future)).toBe('PENDING');
            expect(await st(ids.paid)).toBe('PAID');
            expect(await st(ids.canceled)).toBe('CANCELED');
            expect(alerts).toHaveLength(1);
            expect(alerts[0].map((a) => a.companyName)).toEqual(['Empresa Prazo', 'Empresa Prazo']);
            expect(alerts[0][0]).toMatchObject({ referenceMonth: '05/2026', amountCents: 12_345, dueDateLabel: '09/05/2026' }); // gravado como 10/05 03:59Z = 09/05 23:59 em Campo Grande
        });
        it('rodar de novo não marca nem avisa outra vez', async () => {
            expect(await job.execute({ now: NOW })).toEqual({ marked: 0, total_amount_cents: 0, reminders_sent: 0 }); // nem marca nem manda e-mail em dobro
            expect(alerts).toHaveLength(1);
        });
        it('se o aviso falhar, o status continua gravado (o aviso é um extra)', async () => {
            await mk(uuidV4(), 'PENDING', '2026-05-15T03:59:59Z', 700, '03/2026');
            const failing = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async () => { throw new Error('slack fora'); } }, fakeMail);
            expect((await failing.execute({ now: NOW })).marked).toBe(1);
        });
        it('o admin consegue marcar paga uma fatura vencida', async () => {
            const res = await request(app).patch(`/admin/invoices/${ids.late}/pay`).set(auth(adminToken));
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('PAID');
        });
    });

    describe('lembrete por e-mail da fatura vencida', () => {
        it('vai só para o administrador e para quem tem Financeiro, ativos; não vai para Marketing nem para usuário inativo', () => {
            const to = new Set(mails.map((m) => m.to));
            expect(to).toEqual(new Set([`rhadmin-${ids.rhAdmin}@t.com`, `fin-${ids.fin}@t.com`]));
            expect(mails[0].subject).toContain('Fatura de benefícios vencida');
            expect(mails[0].body).toMatch(/R\$\s?123,45/);
            expect(mails[0].body).toContain('09/05/2026'); // data no fuso da empresa
        });
        it('repete só depois de 7 dias; antes disso a rotina não manda de novo', async () => {
            const job = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async () => {} }, fakeMail);
            const before = mails.length;
            expect((await job.execute({ now: new Date('2026-06-05T12:00:00Z') })).reminders_sent).toBe(0); // 4 dias depois
            expect(mails.length).toBe(before);
            const again = await job.execute({ now: new Date('2026-06-09T12:00:00Z') }); // 8 dias depois
            expect(again.reminders_sent).toBeGreaterThan(0);
        });
        it('se nenhum e-mail sair, a reserva é desfeita e a próxima rodada tenta de novo', async () => {
            const inv = uuidV4();
            await mk(inv, 'OVERDUE', '2026-05-12T03:59:59Z', 4_200, '01/2026');
            const broken = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async () => {} }, { sendMail: async () => { throw new Error('smtp fora'); } });
            const r = await broken.execute({ now: new Date('2026-07-01T12:00:00Z') });
            expect(r.reminders_sent).toBe(0);
            expect((await prismaClient.employerInvoice.findUnique({ where: { uuid: inv } }))!.overdue_reminded_at).toBeNull();
        });
    });

    describe('suspensão manual das compras novas do pós-pago', () => {
        const susp = (t: string | null, body: any, company = employer) => request(app).patch(`/admin/companies/${company}/postpaid-suspension`).set(t ? auth(t) : {}).send(body);
        const spend = (ui: string) => prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ui, 1_000, 'sem saldo'));

        it('antes de suspender a compra no pós-pago funciona', async () => {
            expect(await spend(ids.uiPos)).toBe(99_000);
        });
        it('sem login 401; vendedor 403; empresa inexistente 404; loja 400', async () => {
            expect((await susp(null, { suspended: true, reason: 'fatura atrasada' })).status).toBe(401);
            expect((await susp(sellerToken, { suspended: true, reason: 'fatura atrasada' })).status).toBe(403);
            expect((await susp(adminToken, { suspended: true, reason: 'fatura atrasada' }, uuidV4())).status).toBe(404);
            expect((await susp(adminToken, { suspended: true, reason: 'fatura atrasada' }, store)).status).toBe(400);
        });
        it('empregador_comercio (contrata benefícios e também recebe) também pode ser suspenso e liberado', async () => {
            const mixed = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador_comercio', fantasy_name: 'Mista' })).uuid;
            expect((await susp(adminToken, { suspended: true, reason: 'fatura atrasada' }, mixed)).status).toBe(200);
            expect((await susp(adminToken, { suspended: false }, mixed)).status).toBe(200);
        });
        it('exige o motivo e um valor booleano', async () => {
            expect((await susp(adminToken, { suspended: true })).status).toBe(400);
            expect((await susp(adminToken, { suspended: true, reason: 'abc' })).status).toBe(400);
            expect((await susp(adminToken, { suspended: 'sim', reason: 'fatura atrasada' })).status).toBe(400);
        });
        it('liberar quando não está suspensa é recusado', async () => {
            expect((await susp(adminToken, { suspended: false })).status).toBe(400);
        });
        it('suspensa: compra nova no pós-pago é recusada com mensagem clara, mas pré-pago e a carteira Correct seguem normais; saldo não muda', async () => {
            const res = await susp(adminToken, { suspended: true, reason: 'Fatura de 05/2026 atrasada' });
            expect(res.status).toBe(200);
            expect(res.body.postpaid_suspended).toBe(true);
            await expect(spend(ids.uiPos)).rejects.toMatchObject({ statusCode: 403, message: expect.stringContaining('temporariamente indisponível') });
            expect((await prismaClient.userItem.findUnique({ where: { uuid: ids.uiPos } }))!.balance).toBe(99_000);
            expect(await spend(ids.uiPre)).toBe(99_000); // pré-pago não é afetado
            const co = await prismaClient.businessInfo.findUnique({ where: { uuid: employer } });
            expect(co!.postpaid_suspended_reason).toBe('Fatura de 05/2026 atrasada');
            expect(co!.postpaid_suspended_by).toBe(ids.admin); // quem suspendeu fica registrado
        });
        it('suspender de novo é recusado', async () => {
            expect((await susp(adminToken, { suspended: true, reason: 'outra vez' })).status).toBe(400);
        });
        it('o aviso do painel do empregador mostra fatura vencida e suspensão, só para Financeiro/administrador', async () => {
            const get = (t?: string) => request(app).get('/business/invoices/alert').set(t ? auth(t) : {});
            expect((await get()).status).toBe(401);
            expect((await get(tokens.mkt)).status).toBe(403);
            const res = await get(tokens.fin);
            expect(res.status).toBe(200);
            expect(res.body).toMatchObject({ has_overdue: true, postpaid_suspended: true });
            expect(res.body.overdue_count).toBeGreaterThan(0);
            expect((await get(tokens.rhadmin)).status).toBe(200);
        });
        it('liberada: a compra volta a funcionar', async () => {
            const res = await susp(adminToken, { suspended: false });
            expect(res.status).toBe(200);
            expect(res.body.postpaid_suspended).toBe(false);
            expect(await spend(ids.uiPos)).toBe(98_000);
            const co = await prismaClient.businessInfo.findUnique({ where: { uuid: employer } });
            expect(co!.postpaid_suspended_at).toBeNull();
            expect(co!.postpaid_suspended_reason).toBeNull();
        });
    });

    describe('ajuste do vencimento de uma fatura', () => {
        const inv = uuidV4();
        beforeAll(async () => { await mk(inv, 'OVERDUE', '2026-05-10T03:59:59Z', 9_000, '02/2026'); });

        it('sem login 401; vendedor 403', async () => {
            expect((await request(app).patch(`/admin/invoices/${inv}/due-date`).send({ due_date: '2099-01-10' })).status).toBe(401);
            expect((await request(app).patch(`/admin/invoices/${inv}/due-date`).set(auth(sellerToken)).send({ due_date: '2099-01-10' })).status).toBe(403);
        });
        it.each([['10/01/2099'], ['2099-02-30'], [''], [undefined], ['2099-13-01']])('data inválida (%p): 400', async (bad) => {
            expect((await request(app).patch(`/admin/invoices/${inv}/due-date`).set(auth(adminToken)).send({ due_date: bad })).status).toBe(400);
        });
        it('data futura: vale até o fim do dia no fuso da empresa e a fatura deixa de ser "vencida"', async () => {
            const res = await request(app).patch(`/admin/invoices/${inv}/due-date`).set(auth(adminToken)).send({ due_date: '2099-01-10' });
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('PENDING');
            expect(res.body.due_date).toBe('2099-01-11T03:59:59.999Z'); // Campo Grande (UTC-4): 23:59:59 do dia 10
        });
        it('data passada não muda o status sozinha (a rotina diária marca vencida)', async () => {
            const res = await request(app).patch(`/admin/invoices/${inv}/due-date`).set(auth(adminToken)).send({ due_date: '2020-01-10' });
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('PENDING');
        });
        it('fatura paga, cancelada ou inexistente não muda de vencimento', async () => {
            expect((await request(app).patch(`/admin/invoices/${ids.paid}/due-date`).set(auth(adminToken)).send({ due_date: '2099-01-10' })).status).toBe(400);
            expect((await request(app).patch(`/admin/invoices/${ids.canceled}/due-date`).set(auth(adminToken)).send({ due_date: '2099-01-10' })).status).toBe(400);
            expect((await request(app).patch(`/admin/invoices/${uuidV4()}/due-date`).set(auth(adminToken)).send({ due_date: '2099-01-10' })).status).toBe(404);
        });
    });
});
