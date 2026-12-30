import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { buildInvoiceCsv, buildInvoiceHtml, csvCell } from '../../../modules/Invoices/application/invoice-report-formats';
import { InvoicesPrismaRepository } from '../../../modules/Invoices/infra/databases/prisma/repositories/invoices.prisma.repository';
import { GetInvoiceReportUsecase } from '../../../modules/Invoices/application/usecases/get-invoice-report.usecase';
import { runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';

// Relatório da fatura: admin da Correct e RH leem as MESMAS linhas, em JSON, CSV e PDF.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const now = () => new Date().toISOString();

describe('E2E - Relatório da fatura (JSON, CSV e PDF)', () => {
    const ids = { finUser: uuidV4(), mktUser: uuidV4(), admin: uuidV4(), seller: uuidV4(), userA: uuidV4(), userB: uuidV4(), rhA: uuidV4(), rhB: uuidV4(), invoice: uuidV4(), otherInvoice: uuidV4() };
    let employerA: string; let employerB: string;
    let finToken: string; let mktToken: string; let adminToken: string; let sellerToken: string; let rhToken: string; let rhOtherToken: string;
    const txs: string[] = [uuidV4(), uuidV4(), uuidV4(), uuidV4()];

    beforeAll(async () => {
        employerA = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Padaria "Pão & Cia"' })).uuid;
        employerB = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Outra Empresa' })).uuid;
        await prismaClient.correctAdmin.create({ data: { uuid: ids.admin, name: 'Adm', userName: `adm-${ids.admin.slice(0, 6)}`, email: `adm-${ids.admin}@c.com`, password: 'h', isAdmin: true } });
        await prismaClient.correctAdmin.create({ data: { uuid: ids.seller, name: 'Vend', userName: `ven-${ids.seller.slice(0, 6)}`, email: `ven-${ids.seller}@c.com`, password: 'h', isAdmin: false } });
        adminToken = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'adm' } as any);
        sellerToken = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'ven' } as any);
        for (const [uuid, biz] of [[ids.rhA, employerA], [ids.rhB, employerB]]) {
            await prismaClient.businessUser.create({ data: { uuid, business_info_uuid: biz, name: 'RH', user_name: `rh_${uuid.slice(0, 8)}`, email: `rh-${uuid}@t.com`, password: 'h', is_admin: true, permissions: ['all'], status: 'active' } as any });
        }
        // Usuários comuns da mesma empresa: um com permissão de finanças e outro só de marketing (sem admin, sem "all").
        for (const [uuid, perms] of [[ids.finUser, ['finances']], [ids.mktUser, ['marketing']]] as const) {
            await prismaClient.businessUser.create({ data: { uuid, business_info_uuid: employerA, name: 'Comum', user_name: `cm_${uuid.slice(0, 8)}`, email: `cm-${uuid}@t.com`, password: 'h', is_admin: false, permissions: [...perms], status: 'active' } as any });
        }
        finToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.finUser }, business_info_uuid: { uuid: employerA } } as any);
        mktToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.mktUser }, business_info_uuid: { uuid: employerA } } as any);
        rhToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.rhA }, business_info_uuid: { uuid: employerA } } as any);
        rhOtherToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.rhB }, business_info_uuid: { uuid: employerB } } as any);

        await prismaClient.employerInvoice.create({ data: { uuid: ids.invoice, business_info_uuid: employerA, reference_month: '05/2026', cycle_start_date: new Date('2026-04-05T04:00:00Z'), cycle_end_date: new Date('2026-05-05T03:59:59Z'), due_date: new Date('2026-05-06T03:59:59Z'), total_amount: 6050, status: 'PENDING' } });
        await prismaClient.employerInvoice.create({ data: { uuid: ids.otherInvoice, business_info_uuid: employerB, reference_month: '05/2026', cycle_start_date: new Date('2026-04-05T04:00:00Z'), cycle_end_date: new Date('2026-05-05T03:59:59Z'), due_date: new Date('2026-05-06T03:59:59Z'), total_amount: 0, status: 'PENDING' } });
        const line = (tx: string, user: string, name: string, doc: string, code: string | null, amount: number, extra: any = {}) => ({ invoice_uuid: ids.invoice, transaction_uuid: tx, user_info_uuid: user, employee_name: name, employee_document: doc, employee_internal_code: code, item_name: 'Vale Pós', store_name: 'Loja X', sold_at: new Date('2026-04-10T15:00:00Z'), amount, ...extra });
        await prismaClient.employerInvoiceLine.createMany({ data: [
            line(txs[0], ids.userA, 'Ana Silva', '52998224725', 'MAT-1', 1000),
            line(txs[1], ids.userA, 'Ana Silva', '52998224725', 'MAT-1', 2050, { refunded_at: new Date('2026-05-07T12:00:00Z'), refunded_amount: 2050 }),
            line(txs[2], ids.userB, '=HYPERLINK("http://x")', '11144477735', null, 3000),
        ] });
    });

    afterAll(async () => {
        await prismaClient.employerInvoiceLine.deleteMany({ where: { invoice_uuid: { in: [ids.invoice, ids.otherInvoice] } } });
        await prismaClient.employerInvoice.deleteMany({ where: { uuid: { in: [ids.invoice, ids.otherInvoice] } } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [ids.rhA, ids.rhB, ids.finUser, ids.mktUser] } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('acesso', () => {
        it('sem login: 401 nas três saídas, nos dois lados', async () => {
            for (const p of ['', '/export.csv', '/export.pdf']) {
                expect((await request(app).get(`/admin/invoices/${ids.invoice}${p}`)).status).toBe(401);
                expect((await request(app).get(`/business/invoices/${ids.invoice}${p}`)).status).toBe(401);
            }
        });
        it('vendedor da Correct (não administrador): 403', async () => {
            expect((await request(app).get(`/admin/invoices/${ids.invoice}`).set(auth(sellerToken))).status).toBe(403);
            expect((await request(app).get(`/admin/invoices/${ids.invoice}/export.csv`).set(auth(sellerToken))).status).toBe(403);
        });
        it('RH de outra empresa: 404 (não revela que a fatura existe), inclusive no CSV', async () => {
            expect((await request(app).get(`/business/invoices/${ids.invoice}`).set(auth(rhOtherToken))).status).toBe(404);
            expect((await request(app).get(`/business/invoices/${ids.invoice}/export.csv`).set(auth(rhOtherToken))).status).toBe(404);
        });
        it('usuário de empresa sem empresa identificada não vê nada (falha fechada, nunca libera tudo)', async () => {
            const { InvoiceReportController } = await import('../../../modules/Invoices/presentation/controllers/invoice-report.controller');
            const controller = new InvoiceReportController(new GetInvoiceReportUsecase(new InvoicesPrismaRepository()), 'company');
            for (const companyUser of [undefined, { businessInfoUuid: '' }, { businessInfoUuid: undefined }]) {
                const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis(), setHeader: jest.fn(), send: jest.fn() };
                await controller.json({ params: { uuid: ids.invoice }, query: {}, companyUser } as any, res);
                expect(res.status).toHaveBeenCalledWith(403);
                await controller.csv({ params: { uuid: ids.invoice }, query: {}, companyUser } as any, res);
                expect(res.send).not.toHaveBeenCalled();
            }
        });
        it('só administrador da empresa e quem tem permissão de finanças vê a fatura; outros cargos levam 403', async () => {
            for (const p of ['', '/export.csv', '/export.pdf']) {
                expect((await request(app).get(`/business/invoices/${ids.invoice}${p}`).set(auth(mktToken))).status).toBe(403);
            }
            expect((await request(app).get(`/business/invoices`).set(auth(mktToken))).status).toBe(403); // a lista também
            await prismaClient.businessUser.update({ where: { uuid: ids.mktUser }, data: { permissions: [] } });
            expect((await request(app).get(`/business/invoices/${ids.invoice}`).set(auth(mktToken))).status).toBe(403); // sem nenhuma permissão
            expect((await request(app).get(`/business/invoices/${ids.invoice}`).set(auth(finToken))).status).toBe(200);
            expect((await request(app).get(`/business/invoices/${ids.invoice}/export.csv`).set(auth(finToken))).status).toBe(200);
            expect((await request(app).get(`/business/invoices`).set(auth(finToken))).status).toBe(200);
            expect((await request(app).get(`/business/invoices/${ids.invoice}`).set(auth(rhToken))).status).toBe(200); // administrador
        });
        it('a lista de faturas informa o fuso da empresa (para as telas mostrarem as datas do ciclo no fuso certo)', async () => {
            const a = await request(app).get('/admin/invoices?limit=50').set(auth(adminToken));
            const mine = a.body.data.find((i: any) => i.uuid === ids.invoice);
            expect(mine.timezone).toBe('America/Campo_Grande');
            const b = await request(app).get('/business/invoices').set(auth(rhToken));
            expect(b.body.data[0].timezone).toBe('America/Campo_Grande');
            // Com outro fuso na empresa, a lista acompanha (não é só o valor padrão).
            await prismaClient.businessInfo.update({ where: { uuid: employerA }, data: { timezone: 'America/Sao_Paulo' } });
            try {
                const c = await request(app).get('/business/invoices').set(auth(rhToken));
                expect(c.body.data[0].timezone).toBe('America/Sao_Paulo');
            } finally {
                await prismaClient.businessInfo.update({ where: { uuid: employerA }, data: { timezone: 'America/Campo_Grande' } });
            }
        });
        it('fatura inexistente: 404', async () => {
            expect((await request(app).get(`/admin/invoices/${uuidV4()}`).set(auth(adminToken))).status).toBe(404);
        });
    });

    describe('admin e RH veem exatamente os mesmos dados', () => {
        it('JSON igual nos dois lados e total igual à soma das linhas', async () => {
            const a = await request(app).get(`/admin/invoices/${ids.invoice}`).set(auth(adminToken));
            const b = await request(app).get(`/business/invoices/${ids.invoice}`).set(auth(rhToken));
            expect(a.status).toBe(200);
            expect(b.status).toBe(200);
            expect(b.body).toEqual(a.body);
            expect(a.body.invoice.total_amount).toBe(6050);
            expect(a.body.lines.reduce((s: number, l: any) => s + l.amount, 0)).toBe(6050);
            expect(a.body.employees.reduce((s: number, e: any) => s + e.total_amount, 0)).toBe(6050);
            expect(a.body.employees.find((e: any) => e.employee_name === 'Ana Silva')).toMatchObject({ sales_count: 2, total_amount: 3050, refunded_after_close_amount: 2050 });
            expect(a.body.refunded_after_close_total).toBe(2050);
        });
        it('CSV igual nos dois lados, para resumo e detalhe', async () => {
            for (const tipo of ['resumo', 'detalhe']) {
                const a = await request(app).get(`/admin/invoices/${ids.invoice}/export.csv?tipo=${tipo}`).set(auth(adminToken));
                const b = await request(app).get(`/business/invoices/${ids.invoice}/export.csv?tipo=${tipo}`).set(auth(rhToken));
                expect(a.status).toBe(200);
                expect(b.text).toBe(a.text);
                expect(a.headers['content-type']).toContain('text/csv');
                expect(a.headers['content-disposition']).toMatch(/attachment; filename="fatura-padaria-pao-cia-05-2026-/);
            }
        });
    });

    describe('formato do CSV (Excel brasileiro)', () => {
        let report: any;
        beforeAll(async () => { report = await new GetInvoiceReportUsecase(new InvoicesPrismaRepository()).execute(ids.invoice); });

        it('resumo: BOM, ponto e vírgula, vírgula decimal, uma linha por colaborador e total', () => {
            const csv = buildInvoiceCsv(report, 'resumo');
            expect(csv.charCodeAt(0)).toBe(0xFEFF);
            const lines = csv.slice(1).trim().split('\r\n');
            expect(lines[0]).toBe('Matrícula;CPF;Colaborador;Vendas;Valor cobrado (R$);Estornado após o fechamento (R$)');
            expect(lines).toContain('MAT-1;529.982.247-25;Ana Silva;2;30,50;20,50');
            expect(lines[lines.length - 1]).toBe(';;TOTAL;3;60,50;20,50');
            expect(lines).toHaveLength(4); // cabeçalho + 2 colaboradores + total
        });
        it('detalhe: data no fuso da empresa, uma linha por venda e total', () => {
            const lines = buildInvoiceCsv(report, 'detalhe').slice(1).trim().split('\r\n');
            expect(lines).toHaveLength(5); // cabeçalho + 3 vendas + total
            expect(lines[1]).toContain('10/04/2026 11:00'); // 15:00Z em Campo Grande (UTC-4)
            expect(lines.some((l) => l.includes('20,50') && l.includes('07/05/2026'))).toBe(true);
            expect(lines[lines.length - 1]).toBe(';;;;;TOTAL;60,50;20,50;');
        });
        it('neutraliza fórmulas de planilha vindas de nomes e escapa aspas e separadores', () => {
            expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
            expect(csvCell('+55 11')).toBe("'+55 11");
            expect(csvCell('a;b')).toBe('"a;b"');
            expect(csvCell('linha1\nlinha2')).toBe('"linha1\nlinha2"');
            expect(csvCell(-5)).toBe('-5'); // número negativo de verdade não é alterado
            expect(buildInvoiceCsv(report, 'resumo')).not.toMatch(/;=HYPERLINK/);
        });
    });

    describe('demonstrativo (HTML que vira PDF)', () => {
        it('traz total, ciclo, resumo, aviso de estorno e escapa o texto vindo do banco', async () => {
            const report = await new GetInvoiceReportUsecase(new InvoicesPrismaRepository()).execute(ids.invoice);
            const html = buildInvoiceHtml(report);
            expect(html).toContain('Demonstrativo da fatura 05/2026');
            expect(html).toContain('Padaria &quot;Pão &amp; Cia&quot;');
            expect(html).toContain('05/04/2026 a 05/05/2026'.replace('05/05', '04/05')); // ciclo mostrado no fuso da empresa
            expect(html).toMatch(/R\$\s60,50/);
            expect(html).toContain('devolvidos pela Correct ao colaborador');
            expect(html).not.toContain('<script');
            expect(html).toContain('=HYPERLINK(&quot;http://x&quot;)');
        });
        it('rota do PDF responde 200 com application/pdf quando há navegador local, ou 500 limpo sem ele', async () => {
            const res = await request(app).get(`/admin/invoices/${ids.invoice}/export.pdf`).set(auth(adminToken)).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
            if (res.status === 200) {
                expect(res.headers['content-type']).toContain('application/pdf');
                expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
            } else {
                expect(res.status).toBe(500); // sem Chromium neste computador: erro tratado, sem vazar detalhe
                expect(JSON.parse((res.body as Buffer).toString())).toEqual({ error: 'Não foi possível gerar o PDF.' });
            }
        }, 60_000);
    });

    describe('relatório de conciliação', () => {
        it('detecta fatura cujo total difere da soma das linhas, e linha estornada sem extrato', async () => {
            const findings = await runReconciliation();
            const total = findings.find((f) => f.code === 'FATURA_TOTAL_DIFERENTE_DAS_LINHAS')!;
            expect(total.samples.map((s: any) => s.uuid)).not.toContain(ids.invoice); // a fatura do teste fecha (6050 = soma)
            await prismaClient.employerInvoice.update({ where: { uuid: ids.invoice }, data: { total_amount: 9999 } });
            const broken = (await runReconciliation()).find((f) => f.code === 'FATURA_TOTAL_DIFERENTE_DAS_LINHAS')!;
            expect(broken.samples.map((s: any) => s.uuid)).toContain(ids.invoice);
            await prismaClient.employerInvoice.update({ where: { uuid: ids.invoice }, data: { total_amount: 6050 } });

            const noStatement = (await runReconciliation()).find((f) => f.code === 'FATURA_ESTORNO_SEM_EXTRATO')!;
            expect(noStatement.samples.map((s: any) => s.transaction_uuid)).toContain(txs[1]); // estornada, sem lançamento no extrato
        });
    });
});
