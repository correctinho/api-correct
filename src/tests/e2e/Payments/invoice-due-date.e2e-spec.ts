import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { MarkOverdueInvoicesJob } from '../../../modules/CronJobs/Invoices/MarkOverdueInvoicesJob';

// Vencimento da fatura do empregador: prazo por empresa, ajuste pelo admin e rotina que marca "vencida".
// O vencimento é referência interna (boleto/Pix emitido à mão pode ter outra data): a rotina só marca e avisa.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('E2E - Vencimento da fatura do empregador', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), late: uuidV4(), lateB: uuidV4(), future: uuidV4(), paid: uuidV4(), canceled: uuidV4() };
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
    });

    afterAll(async () => {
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
        const job = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async (items) => { alerts.push(items); } });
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
            expect(result).toEqual({ marked: 2, total_amount_cents: 17_345 });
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
            expect(await job.execute({ now: NOW })).toEqual({ marked: 0, total_amount_cents: 0 });
            expect(alerts).toHaveLength(1);
        });
        it('se o aviso falhar, o status continua gravado (o aviso é um extra)', async () => {
            await mk(uuidV4(), 'PENDING', '2026-05-15T03:59:59Z', 700, '03/2026');
            const failing = new MarkOverdueInvoicesJob({ sendInvoiceOverdueAlert: async () => { throw new Error('slack fora'); } });
            expect((await failing.execute({ now: NOW })).marked).toBe(1);
        });
        it('o admin consegue marcar paga uma fatura vencida', async () => {
            const res = await request(app).patch(`/admin/invoices/${ids.late}/pay`).set(auth(adminToken));
            expect(res.status).toBe(200);
            expect(res.body.status).toBe('PAID');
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
