import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { CloudflareR2Storage } from '../../../infra/providers/storage/implementations/cloudflare-r2/cloudflare-r2.storage';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { MailProviderSelector } from '../../../infra/providers/MailProvider/MailProviderSelector';

// Comprovante de pagamento da fatura: o empregador envia, o admin confirma (paga a fatura) ou recusa com motivo.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 1)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 2)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 3)]);

describe('E2E - Comprovante da fatura do empregador', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), rh: uuidV4(), fin: uuidV4(), mkt: uuidV4(), otherFin: uuidV4(), inv: uuidV4(), invRace: uuidV4(), invPaid: uuidV4(), invCanceled: uuidV4(), invOther: uuidV4() };
    let a: string; let b: string; let adminToken: string; let sellerToken: string;
    const tk: Record<string, string> = {};
    const mails: any[] = [];
    let upload: jest.SpyInstance; let del: jest.SpyInstance; let slack: jest.SpyInstance;
    let proofUuids: string[] = [];

    const mkInv = (uuid: string, biz: string, status: any, ref = '05/2026') => prismaClient.employerInvoice.create({ data: { uuid, business_info_uuid: biz, reference_month: ref, cycle_start_date: new Date('2026-04-05'), cycle_end_date: new Date('2026-05-04'), due_date: new Date('2026-12-01T03:59:59Z'), total_amount: 50_000, status } });
    const send = (token: string | null, inv: string, buf: Buffer | null, name = 'comprovante.pdf', type?: string) => {
        const r = request(app).post(`/business/invoices/${inv}/proofs`).set(token ? auth(token) : {});
        return buf ? r.attach('file', buf, { filename: name, contentType: type }) : r;
    };

    beforeAll(async () => {
        a = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empresa A' })).uuid;
        b = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empresa B' })).uuid;
        await prismaClient.correctAdmin.create({ data: { uuid: ids.admin, name: 'Adm', userName: `adm-${ids.admin.slice(0, 6)}`, email: `adm-${ids.admin}@c.com`, password: 'h', isAdmin: true } });
        await prismaClient.correctAdmin.create({ data: { uuid: ids.seller, name: 'Vend', userName: `ven-${ids.seller.slice(0, 6)}`, email: `ven-${ids.seller}@c.com`, password: 'h', isAdmin: false } });
        adminToken = new JWTToken().create({ uuid: { uuid: ids.admin }, userName: 'adm' } as any);
        sellerToken = new JWTToken().create({ uuid: { uuid: ids.seller }, userName: 'ven' } as any);
        const mkUser = async (uuid: string, biz: string, name: string, isAdmin: boolean, permissions: string[]) => {
            await prismaClient.businessUser.create({ data: { uuid, business_info_uuid: biz, name, user_name: `${name}_${uuid.slice(0, 6)}`, email: `${name}-${uuid}@t.com`, password: 'h', is_admin: isAdmin, permissions, status: 'active' } as any });
            tk[name] = new CompanyAdminJWToken().create({ uuid: { uuid }, business_info_uuid: { uuid: biz } } as any);
        };
        await mkUser(ids.rh, a, 'rh', true, ['all']);
        await mkUser(ids.fin, a, 'fin', false, ['finances']);
        await mkUser(ids.mkt, a, 'mkt', false, ['marketing']);
        await mkUser(ids.otherFin, b, 'otherfin', false, ['finances']);
        await mkInv(ids.inv, a, 'OVERDUE');
        await mkInv(ids.invRace, a, 'PENDING', '06/2026');
        await mkInv(ids.invPaid, a, 'PAID', '03/2026');
        await mkInv(ids.invCanceled, a, 'CANCELED', '02/2026');
        await mkInv(ids.invOther, b, 'PENDING');
        upload = jest.spyOn(CloudflareR2Storage.prototype, 'upload').mockImplementation(async (f: any) => ({ data: { url: `p/${f.originalname}`, path: `invoice-proofs/${f.originalname}` }, error: null }));
        del = jest.spyOn(CloudflareR2Storage.prototype, 'delete').mockResolvedValue(undefined as any);
        jest.spyOn(CloudflareR2Storage.prototype, 'getPresignedUrl').mockImplementation(async (p: string) => `https://signed.test/${p}?x=1`);
        slack = jest.spyOn(AxiosSlackProvider.prototype, 'sendInvoiceProofAlert').mockResolvedValue(undefined);
        jest.spyOn(MailProviderSelector.prototype, 'sendMail').mockImplementation(async (d: any) => { mails.push(d); });
    });

    afterAll(async () => {
        jest.restoreAllMocks();
        await prismaClient.employerInvoiceProof.deleteMany({ where: { business_info_uuid: { in: [a, b] } } });
        await prismaClient.employerInvoice.deleteMany({ where: { business_info_uuid: { in: [a, b] } } });
        await prismaClient.businessUser.deleteMany({ where: { business_info_uuid: { in: [a, b] } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('envio pela empresa', () => {
        it('sem login 401; sem Financeiro (marketing) 403', async () => {
            expect((await send(null, ids.inv, PDF)).status).toBe(401);
            expect((await send(tk.mkt, ids.inv, PDF)).status).toBe(403);
        });
        it('sem arquivo 400; formato errado 400; arquivo com tipo falso (texto passando por PDF) 400; acima de 5 MB 400', async () => {
            expect((await send(tk.fin, ids.inv, null)).status).toBe(400);
            expect((await send(tk.fin, ids.inv, Buffer.from('texto'), 'a.txt', 'text/plain')).status).toBe(400);
            expect((await send(tk.fin, ids.inv, Buffer.from('isto não é um pdf de verdade'), 'falso.pdf', 'application/pdf')).status).toBe(400);
            const big = Buffer.concat([PDF, Buffer.alloc(5 * 1024 * 1024)]);
            const res = await send(tk.fin, ids.inv, big);
            expect(res.status).toBe(400);
            expect(res.body.error).toContain('5 MB');
            expect(upload).not.toHaveBeenCalled(); // nada foi salvo nos casos recusados
        });
        it('fatura de outra empresa responde 404; fatura inexistente 404; paga e cancelada 400', async () => {
            expect((await send(tk.fin, ids.invOther, PDF)).status).toBe(404);
            expect((await send(tk.fin, uuidV4(), PDF)).status).toBe(404);
            expect((await send(tk.fin, ids.invPaid, PDF)).status).toBe(400);
            expect((await send(tk.fin, ids.invCanceled, PDF)).status).toBe(400);
        });
        it('envia PDF: grava como pendente, salva no bucket privado e avisa o Slack com o nome da empresa', async () => {
            const res = await send(tk.fin, ids.inv, PDF);
            expect(res.status).toBe(201);
            expect(res.body.status).toBe('PENDING');
            proofUuids.push(res.body.uuid);
            expect(upload).toHaveBeenCalledWith(expect.anything(), 'invoice-proofs', true, true); // bucket privado e sem recomprimir a imagem
            expect(slack).toHaveBeenCalledWith('Empresa A', '05/2026', ids.inv);
            const row = await prismaClient.employerInvoiceProof.findUnique({ where: { uuid: res.body.uuid } });
            expect(row).toMatchObject({ invoice_uuid: ids.inv, business_info_uuid: a, mime_type: 'application/pdf', uploaded_by: ids.fin, status: 'PENDING' });
            expect(row!.file_path).toMatch(/^invoice-proofs\//);
        });
        it('aceita PNG e JPG (administrador da empresa também envia); o 4º em conferência é recusado', async () => {
            const r2 = await send(tk.rh, ids.inv, PNG, 'foto.png', 'image/png');
            const r3 = await send(tk.fin, ids.inv, JPG, 'foto.jpg', 'image/jpeg');
            expect([r2.status, r3.status]).toEqual([201, 201]);
            proofUuids.push(r2.body.uuid, r3.body.uuid);
            const r4 = await send(tk.fin, ids.inv, PDF);
            expect(r4.status).toBe(400);
            expect(r4.body.error).toContain('3 comprovantes');
            expect(await prismaClient.employerInvoiceProof.count({ where: { invoice_uuid: ids.inv } })).toBe(3);
        });
        it('seis envios simultâneos para a mesma fatura: só 3 ficam e os arquivos extras são apagados do bucket', async () => {
            del.mockClear();
            const results = await Promise.all(Array.from({ length: 6 }, () => send(tk.fin, ids.invRace, PDF)));
            expect(results.filter((r) => r.status === 201)).toHaveLength(3);
            expect(await prismaClient.employerInvoiceProof.count({ where: { invoice_uuid: ids.invRace } })).toBe(3);
            const rejected = results.filter((r) => r.status === 400).length;
            expect(del.mock.calls.length).toBeLessThanOrEqual(rejected); // quem passou pela contagem rápida mas perdeu a corrida limpa o arquivo
        });
        it('se o Slack falhar, o comprovante continua registrado', async () => {
            slack.mockRejectedValueOnce(new Error('slack fora'));
            const inv = uuidV4();
            await mkInv(inv, a, 'PENDING', '07/2026');
            expect((await send(tk.fin, inv, PDF)).status).toBe(201);
            expect(await prismaClient.employerInvoiceProof.count({ where: { invoice_uuid: inv } })).toBe(1);
        });
    });

    describe('o que a empresa enxerga', () => {
        it('lista os comprovantes da própria fatura, sem link do arquivo; fatura de outra empresa 404; marketing 403', async () => {
            const res = await request(app).get(`/business/invoices/${ids.inv}/proofs`).set(auth(tk.fin));
            expect(res.status).toBe(200);
            expect(res.body).toHaveLength(3);
            expect(res.body[0]).not.toHaveProperty('url');
            expect(res.body[0]).not.toHaveProperty('file_path');
            expect((await request(app).get(`/business/invoices/${ids.invOther}/proofs`).set(auth(tk.fin))).status).toBe(404);
            expect((await request(app).get(`/business/invoices/${ids.inv}/proofs`).set(auth(tk.mkt))).status).toBe(403);
            expect((await request(app).get(`/business/invoices/${ids.inv}/proofs`).set(auth(tk.otherfin))).status).toBe(404);
        });
        it('a lista de faturas mostra quantos comprovantes aguardam conferência', async () => {
            const res = await request(app).get('/business/invoices').set(auth(tk.fin));
            expect(res.status).toBe(200);
            const inv = res.body.data.find((i: any) => i.uuid === ids.inv);
            expect(inv.proofs).toEqual({ pending_count: 3, last_rejection: null });
        });
    });

    describe('conferência pelo admin da Correct', () => {
        it('lista com link temporário; sem login 401; vendedor 403; fatura inexistente 404', async () => {
            expect((await request(app).get(`/admin/invoices/${ids.inv}/proofs`)).status).toBe(401);
            expect((await request(app).get(`/admin/invoices/${ids.inv}/proofs`).set(auth(sellerToken))).status).toBe(403);
            expect((await request(app).get(`/admin/invoices/${uuidV4()}/proofs`).set(auth(adminToken))).status).toBe(404);
            const res = await request(app).get(`/admin/invoices/${ids.inv}/proofs`).set(auth(adminToken));
            expect(res.status).toBe(200);
            expect(res.body[0].url).toMatch(/^https:\/\/signed\.test\//);
        });
        it('recusar: vendedor 403; motivo curto 400; comprovante inexistente 404', async () => {
            const rej = (t: string, id: string, body: any) => request(app).patch(`/admin/invoice-proofs/${id}/reject`).set(auth(t)).send(body);
            expect((await rej(sellerToken, proofUuids[0], { reason: 'valor diferente' })).status).toBe(403);
            expect((await rej(adminToken, proofUuids[0], { reason: 'abc' })).status).toBe(400);
            expect((await rej(adminToken, uuidV4(), { reason: 'valor diferente' })).status).toBe(404);
        });
        it('recusar com motivo: grava quem e quando, avisa por e-mail só quem é Financeiro/administrador da empresa e não paga a fatura', async () => {
            const res = await request(app).patch(`/admin/invoice-proofs/${proofUuids[0]}/reject`).set(auth(adminToken)).send({ reason: 'Valor menor que o da fatura' });
            expect(res.status).toBe(200);
            const row = await prismaClient.employerInvoiceProof.findUnique({ where: { uuid: proofUuids[0] } });
            expect(row).toMatchObject({ status: 'REJECTED', reviewed_by: ids.admin, reject_reason: 'Valor menor que o da fatura' });
            expect(row!.reviewed_at).not.toBeNull();
            expect(new Set(mails.map((m) => m.to))).toEqual(new Set([`rh-${ids.rh}@t.com`, `fin-${ids.fin}@t.com`]));
            expect(mails[0].body).toContain('Valor menor que o da fatura');
            expect((await prismaClient.employerInvoice.findUnique({ where: { uuid: ids.inv } }))!.status).toBe('OVERDUE');
        });
        it('recusar de novo o mesmo comprovante 400', async () => {
            expect((await request(app).patch(`/admin/invoice-proofs/${proofUuids[0]}/reject`).set(auth(adminToken)).send({ reason: 'outra vez, sem efeito' })).status).toBe(400);
        });
        it('recusado libera vaga: a empresa reenvia (2 em conferência + 1 novo)', async () => {
            const res = await send(tk.fin, ids.inv, PDF);
            expect(res.status).toBe(201);
            proofUuids.push(res.body.uuid);
        });
        it('o motivo da recusa aparece na lista da empresa só enquanto não houver outro comprovante em conferência', async () => {
            let res = await request(app).get('/business/invoices').set(auth(tk.fin));
            expect(res.body.data.find((i: any) => i.uuid === ids.inv).proofs.last_rejection).toBeNull(); // há novo em conferência
            for (const p of proofUuids.slice(1)) await request(app).patch(`/admin/invoice-proofs/${p}/reject`).set(auth(adminToken)).send({ reason: 'Comprovante ilegível' });
            res = await request(app).get('/business/invoices').set(auth(tk.fin));
            const inv = res.body.data.find((i: any) => i.uuid === ids.inv);
            expect(inv.proofs.pending_count).toBe(0);
            expect(inv.proofs.last_rejection.reason).toBe('Comprovante ilegível');
        });
    });

    describe('confirmar o pagamento', () => {
        let pending: string;
        it('o pagamento da fatura aprova o comprovante em conferência e grava quem confirmou', async () => {
            const res = await send(tk.fin, ids.inv, PDF);
            pending = res.body.uuid;
            const pay = await request(app).patch(`/admin/invoices/${ids.inv}/pay`).set(auth(adminToken));
            expect(pay.status).toBe(200);
            const inv = await prismaClient.employerInvoice.findUnique({ where: { uuid: ids.inv } });
            expect(inv).toMatchObject({ status: 'PAID', paid_confirmed_by: ids.admin });
            expect(await prismaClient.employerInvoiceProof.findUnique({ where: { uuid: pending } })).toMatchObject({ status: 'APPROVED', reviewed_by: ids.admin });
            // os já recusados continuam recusados
            expect(await prismaClient.employerInvoiceProof.count({ where: { invoice_uuid: ids.inv, status: 'REJECTED' } })).toBe(4);
        });
        it('depois de paga: não aceita novo comprovante e não dá para recusar o aprovado', async () => {
            expect((await send(tk.fin, ids.inv, PDF)).status).toBe(400);
            expect((await request(app).patch(`/admin/invoice-proofs/${pending}/reject`).set(auth(adminToken)).send({ reason: 'tarde demais' })).status).toBe(400);
        });
    });
});
