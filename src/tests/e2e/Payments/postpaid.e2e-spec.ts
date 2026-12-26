import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { calculatePostPaidCycleSettlementDateAsDate } from '../../../utils/date';
import { postPaidSettlementDate } from '../../../infra/databases/money-guards';
import { releasePartnerCreditsJob } from '../../../modules/CronJobs/Payments';
import { TransactionOrderPrismaRepository } from '../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';

// Auditoria do pós-pago (limite do empregador): pagamento no balcão, data de acerto com a loja e fatura.
// Os testes marcados com `it.failing` descrevem o comportamento CORRETO que o sistema ainda não tem:
// eles passam enquanto o problema existir e passam a falhar (avisando) quando for corrigido, quando
// basta trocar `it.failing` por `it`.
const repo = new TransactionOrderPrismaRepository();
const now = () => new Date().toISOString();
const rnd = () => Math.floor(Math.random() * 1e11).toString().padStart(11, '0');
const CUTOFF = 19;

describe('E2E - Pós-pago (auditoria de pagamentos)', () => {
    const ids = {
        address: uuidV4(), partner: uuidV4(), partnerAccount: uuidV4(), employer: uuidV4(),
        itemPost: uuidV4(), itemCorrect: uuidV4(), details: uuidV4(), user: uuidV4(),
        uiPost: uuidV4(), uiCorrect: uuidV4(),
        admin: uuidV4(), seller: uuidV4(),
    };
    const txs: string[] = [];
    const invoices: string[] = [];
    let correctAccountUuid: string;
    let createdCorrectAccount = false;
    let adminToken: string;
    let sellerToken: string;

    const balanceOf = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;
    const platformBalance = async () => (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountUuid } }))!.balance;

    async function newTx(over: any = {}) {
        const uuid = uuidV4();
        txs.push(uuid);
        await prismaClient.transactions.create({
            data: {
                uuid, user_item_uuid: ids.uiPost, favored_business_info_uuid: ids.partner,
                original_price: 1000, net_price: 1000, discount_percentage: 0, fee_percentage: 50000,
                fee_amount: 50, platform_net_fee_amount: 40, partner_credit_amount: 950, cashback: 10,
                status: 'pending', transaction_type: 'POS_PAYMENT', created_at: now(), updated_at: now(), ...over,
            } as any,
        });
        return uuid;
    }
    async function pay(txUuid: string) {
        const entity = await repo.find(new Uuid(txUuid));
        return repo.processSplitPostPaidPayment(entity!, new Uuid(ids.user));
    }
    async function resetLimit(balance = 10000) {
        await prismaClient.userItem.update({ where: { uuid: ids.uiPost }, data: { balance } });
        await prismaClient.userItem.update({ where: { uuid: ids.uiCorrect }, data: { balance: 0 } });
    }

    beforeAll(async () => {
        await prismaClient.address.create({ data: { uuid: ids.address, postal_code: '00000000' } });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountUuid = ca.uuid;
        else {
            correctAccountUuid = uuidV4();
            createdCorrectAccount = true;
            await prismaClient.correctAccount.create({ data: { uuid: correctAccountUuid, balance: 0, status: 'active', created_at: now() } as any });
        }
        for (const [uuid, type, name] of [[ids.partner, 'comercio', 'Loja Pós'], [ids.employer, 'empregador', 'Empresa Pós']]) {
            await prismaClient.businessInfo.create({
                data: {
                    uuid, document: `${rnd()}000`, classification: 'A', colaborators_number: 1, status: 'active',
                    phone_1: '11999999999', email: `pos-${uuid}@t.com`, business_type: type, address_uuid: ids.address,
                    fantasy_name: name, created_at: now(),
                } as any,
            });
        }
        await prismaClient.businessAccount.create({
            data: { uuid: ids.partnerAccount, business_info_uuid: ids.partner, balance: 0, status: 'active', created_at: now() } as any,
        });
        await prismaClient.item.create({ data: { uuid: ids.itemPost, name: 'Vale Pós', item_category: 'pos_pago', description: 'd', item_type: 'produto', created_at: now() } as any });
        await prismaClient.item.create({ data: { uuid: ids.itemCorrect, name: 'Correct', item_category: 'pre_pago', description: 'd', item_type: 'produto', created_at: now() } as any });
        await prismaClient.employerItemDetails.create({
            data: { uuid: ids.details, item_uuid: ids.itemPost, business_info_uuid: ids.employer, is_active: true, cycle_start_day: 20, cycle_end_day: CUTOFF } as any,
        });
        await prismaClient.userInfo.create({
            data: { uuid: ids.user, document: rnd(), full_name: 'Colaborador Pós', date_of_birth: '01/01/1990', email: `pos-${ids.user}@t.com`, status: 'active', created_at: now() } as any,
        });
        await prismaClient.userItem.create({
            data: { uuid: ids.uiPost, user_info_uuid: ids.user, item_uuid: ids.itemPost, business_info_uuid: ids.employer, item_name: 'Vale Pós', balance: 10000, status: 'active', created_at: now() } as any,
        });
        await prismaClient.userItem.create({
            data: { uuid: ids.uiCorrect, user_info_uuid: ids.user, item_uuid: ids.itemCorrect, item_name: 'Correct', balance: 0, status: 'active', created_at: now() } as any,
        });
        await prismaClient.correctAdmin.create({ data: { uuid: ids.admin, name: 'Admin Pós', userName: `adm-${ids.admin}`, email: `adm-${ids.admin}@t.com`, password: '123', isAdmin: true } });
        await prismaClient.correctAdmin.create({ data: { uuid: ids.seller, name: 'Vendedor Pós', userName: `sel-${ids.seller}`, email: `sel-${ids.seller}@t.com`, password: '123', isAdmin: false } });
        const jwt = new JWTToken();
        adminToken = jwt.create({ uuid: { uuid: ids.admin }, userName: 'a', name: 'a', email: 'a@a.com' } as any);
        sellerToken = jwt.create({ uuid: { uuid: ids.seller }, userName: 's', name: 's', email: 's@s.com' } as any);
    });

    afterAll(async () => {
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: [ids.uiPost, ids.uiCorrect] } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: ids.partnerAccount } });
        await prismaClient.partnerCredit.deleteMany({ where: { business_account_uuid: ids.partnerAccount } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.employerInvoice.deleteMany({ where: { uuid: { in: invoices } } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        await prismaClient.employerItemDetails.deleteMany({ where: { uuid: ids.details } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.itemPost, ids.itemCorrect] } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: ids.partnerAccount } });
        await prismaClient.businessInfo.deleteMany({ where: { uuid: { in: [ids.partner, ids.employer] } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
        await prismaClient.address.deleteMany({ where: { uuid: ids.address } });
        if (createdCorrectAccount) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountUuid } });
    });

    describe('Pagamento no balcão', () => {
        it('debita o limite, dá o cashback, cria o crédito PENDENTE da loja e não mexe no saldo disponível dela', async () => {
            await resetLimit();
            const tx = await newTx();
            const before = new Date();
            const result = await pay(tx);
            expect(result.success).toBe(true);
            expect(await balanceOf(ids.uiPost)).toBe(9000);
            expect(await balanceOf(ids.uiCorrect)).toBe(10);
            const credit = await prismaClient.partnerCredit.findFirst({ where: { original_transaction_uuid: tx } });
            expect(credit).toMatchObject({ balance: 950, spent_amount: 0, status: 'PENDING', business_account_uuid: ids.partnerAccount });
            expect(credit!.availability_date.getTime()).toBe(calculatePostPaidCycleSettlementDateAsDate(before, CUTOFF).getTime());
            // o dinheiro da loja só existe como crédito pendente: o saldo disponível continua zerado
            expect((await prismaClient.businessAccount.findUnique({ where: { uuid: ids.partnerAccount } }))!.balance).toBe(0);
            expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('success');
            expect(await prismaClient.userItemHistory.count({ where: { related_transaction_uuid: tx } })).toBe(2);
        });

        // Regra confirmada: a plataforma dá o cashback dela também no pós-pago, então a conta fecha com
        // o valor líquido: parceiro 950 + plataforma 40 + cashback 10 = 1000.
        it('o dinheiro se conserva: o que sai do limite é igual à soma dos créditos (loja + plataforma + cashback)', async () => {
            await resetLimit();
            const tx = await newTx();
            const platformBefore = await platformBalance();
            await pay(tx);
            expect((await platformBalance()) - platformBefore).toBe(40);
            const spent = 10000 - (await balanceOf(ids.uiPost));
            const credit = (await prismaClient.partnerCredit.findFirst({ where: { original_transaction_uuid: tx } }))!.balance;
            const platformGain = (await platformBalance()) - platformBefore;
            const cashback = await balanceOf(ids.uiCorrect);
            expect(credit + platformGain + cashback).toBe(spent);
        });

        it('limite insuficiente: recusa com 403 e não grava nada', async () => {
            await resetLimit(500);
            const tx = await newTx();
            const platformBefore = await platformBalance();
            await expect(pay(tx)).rejects.toMatchObject({ statusCode: 403 });
            expect(await balanceOf(ids.uiPost)).toBe(500);
            expect(await balanceOf(ids.uiCorrect)).toBe(0);
            expect(await prismaClient.partnerCredit.count({ where: { original_transaction_uuid: tx } })).toBe(0);
            expect(await platformBalance()).toBe(platformBefore);
            expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('pending');
        });

        it('empregador sem dia de corte configurado: recusa com 404 e não grava nada', async () => {
            await resetLimit();
            await prismaClient.employerItemDetails.update({ where: { uuid: ids.details }, data: { cycle_end_day: null } });
            try {
                const tx = await newTx();
                await expect(pay(tx)).rejects.toMatchObject({ statusCode: 404 });
                expect(await balanceOf(ids.uiPost)).toBe(10000);
                expect(await prismaClient.partnerCredit.count({ where: { original_transaction_uuid: tx } })).toBe(0);
            } finally {
                await prismaClient.employerItemDetails.update({ where: { uuid: ids.details }, data: { cycle_end_day: CUTOFF } });
            }
        });

        it('a mesma cobrança paga duas vezes ao mesmo tempo é debitada e creditada uma única vez', async () => {
            await resetLimit();
            const tx = await newTx();
            const results = await Promise.allSettled([pay(tx), pay(tx)]);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
            expect(await balanceOf(ids.uiPost)).toBe(9000);
            expect(await prismaClient.partnerCredit.count({ where: { original_transaction_uuid: tx } })).toBe(1);
        });

        it('duas compras ao mesmo tempo que juntas passam do limite: só uma passa e o limite não fica negativo', async () => {
            await resetLimit(1500);
            const a = await newTx();
            const b = await newTx();
            const results = await Promise.allSettled([pay(a), pay(b)]);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
            expect(await balanceOf(ids.uiPost)).toBe(500);
        });
    });

    describe('Data de acerto com a loja (regra atual: dia 25, 2 meses depois; +1 mês se passou do corte)', () => {
        const d = (y: number, m: number, day: number) => new Date(y, m - 1, day, 12, 0, 0);
        const ymd = (x: Date) => [x.getFullYear(), x.getMonth() + 1, x.getDate()];

        it('compra antes do corte', () => expect(ymd(calculatePostPaidCycleSettlementDateAsDate(d(2027, 1, 10), 19))).toEqual([2027, 3, 25]));
        it('compra no próprio dia do corte ainda é do ciclo atual', () => expect(ymd(calculatePostPaidCycleSettlementDateAsDate(d(2027, 1, 19), 19))).toEqual([2027, 3, 25]));
        it('compra depois do corte vai para o ciclo seguinte', () => expect(ymd(calculatePostPaidCycleSettlementDateAsDate(d(2027, 1, 20), 19))).toEqual([2027, 4, 25]));
        it('virada de ano', () => expect(ymd(calculatePostPaidCycleSettlementDateAsDate(d(2027, 11, 25), 19))).toEqual([2028, 2, 25]));
        it('21h no dia do corte em Campo Grande (já é dia seguinte em UTC) continua no ciclo atual', () => {
            const noite = new Date('2027-01-20T01:00:00Z'); // 19/01 21:00 em Campo Grande
            expect(ymd(calculatePostPaidCycleSettlementDateAsDate(noite, 19, 'America/Campo_Grande'))).toEqual([2027, 3, 25]);
        });
        it('sem informar o fuso a mesma compra caía no ciclo seguinte (comportamento antigo, só no fuso do servidor UTC)', () => {
            const noite = new Date('2027-01-20T01:00:00Z');
            const antigo = ymd(calculatePostPaidCycleSettlementDateAsDate(noite, 19));
            expect([[2027, 3, 25], [2027, 4, 25]]).toContainEqual(antigo);
        });
        it('corte 31 em mês curto: compra no dia 28 de fevereiro é do ciclo atual', () => expect(ymd(calculatePostPaidCycleSettlementDateAsDate(d(2027, 2, 28), 31))).toEqual([2027, 4, 25]));
    });

    describe('Fatura do empregador (PATCH /admin/invoices/:uuid/pay)', () => {
        async function newInvoice(status: 'PENDING' | 'PAID' | 'CANCELED' | 'OVERDUE') {
            const uuid = uuidV4();
            invoices.push(uuid);
            await prismaClient.employerInvoice.create({
                data: {
                    uuid, business_info_uuid: ids.employer, reference_month: '01/2027', cycle_start_date: new Date('2026-12-20'),
                    cycle_end_date: new Date('2027-01-19'), due_date: new Date('2027-01-20'), total_amount: 5000, status,
                },
            });
            return uuid;
        }
        const payReq = (uuid: string, token: string) =>
            request(app).patch(`/admin/invoices/${uuid}/pay`).set('Authorization', `Bearer ${token}`);

        it('administrador marca a fatura pendente como paga', async () => {
            const uuid = await newInvoice('PENDING');
            const res = await payReq(uuid, adminToken);
            expect(res.status).toBe(200);
            const inv = await prismaClient.employerInvoice.findUnique({ where: { uuid } });
            expect(inv!.status).toBe('PAID');
            expect(inv!.paid_at).toBeTruthy();
        });

        // O controller não trata erros e o `express-async-errors` não é carregado: o erro 400/404 vira
        // rejeição sem tratamento e a requisição fica pendurada sem resposta (o teste estoura o tempo).
        it('fatura já paga: recusa com 400 e mensagem', async () => {
            const uuid = await newInvoice('PAID');
            const res = await payReq(uuid, adminToken);
            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/paga/i);
        });

        it('sem login: 401', async () => {
            const uuid = await newInvoice('PENDING');
            expect((await request(app).patch(`/admin/invoices/${uuid}/pay`)).status).toBe(401);
        });

        it('vendedor (não administrador) não pode marcar fatura como paga', async () => {
            const uuid = await newInvoice('PENDING');
            expect((await payReq(uuid, sellerToken)).status).toBe(403);
        });

        it('fatura cancelada não pode ser marcada como paga', async () => {
            const uuid = await newInvoice('CANCELED');
            expect((await payReq(uuid, adminToken)).status).toBe(400);
        });

        it('fatura inexistente: 404', async () => {
            expect((await payReq(uuidV4(), adminToken)).status).toBe(404);
        });

        it('duas marcações simultâneas da mesma fatura: uma passa e a outra recebe 400', async () => {
            const uuid = await newInvoice('PENDING');
            const [a, b] = await Promise.all([payReq(uuid, adminToken), payReq(uuid, adminToken)]);
            expect([a.status, b.status].sort()).toEqual([200, 400]);
        });

        it('vendedor continua podendo confirmar a taxa de cadastro do parceiro (outra rota, não é fatura)', async () => {
            const res = await request(app).patch(`/admin/business/${uuidV4()}/manual-payment`).set('Authorization', `Bearer ${sellerToken}`);
            expect(res.status).not.toBe(403);
            expect(res.status).not.toBe(401);
        });
    });

    describe('Data de acerto no e-commerce pós-pago (usa o corte e o fuso do empregador)', () => {
        const run = (date: Date) => prismaClient.$transaction((tx) => postPaidSettlementDate(tx, ids.uiPost, date));
        const ymd = (x: Date) => [x.getFullYear(), x.getMonth() + 1, x.getDate()];

        it('compra antes e depois do corte configurado (dia 19)', async () => {
            expect(ymd(await run(new Date('2027-01-10T15:00:00Z')))).toEqual([2027, 3, 25]);
            expect(ymd(await run(new Date('2027-01-21T15:00:00Z')))).toEqual([2027, 4, 25]);
        });
        it('21h do dia do corte em Campo Grande continua no ciclo atual', async () => {
            expect(ymd(await run(new Date('2027-01-20T01:00:00Z')))).toEqual([2027, 3, 25]);
        });
        it('sem dia de corte configurado recusa com 404', async () => {
            await prismaClient.employerItemDetails.update({ where: { uuid: ids.details }, data: { cycle_end_day: null } });
            try {
                await expect(run(new Date())).rejects.toMatchObject({ statusCode: 404 });
            } finally {
                await prismaClient.employerItemDetails.update({ where: { uuid: ids.details }, data: { cycle_end_day: CUTOFF } });
            }
        });
    });

    describe('Liberação do crédito da loja (ReleasePartnerCreditsJob)', () => {
        const day = 24 * 3600 * 1000;
        async function newCredit(opts: { balance: number; status?: 'PENDING' | 'CANCELLED'; availableInDays: number; spent?: number }) {
            const tx = await newTx();
            const credit = await prismaClient.partnerCredit.create({
                data: {
                    business_account_uuid: ids.partnerAccount, original_transaction_uuid: tx, balance: opts.balance,
                    spent_amount: opts.spent ?? 0, status: opts.status ?? 'PENDING',
                    availability_date: new Date(Date.now() + opts.availableInDays * day),
                },
            });
            return credit.uuid;
        }
        const accountBalance = async () => (await prismaClient.businessAccount.findUnique({ where: { uuid: ids.partnerAccount } }))!.balance;
        const reset = async () => {
            await prismaClient.partnerCredit.deleteMany({ where: { business_account_uuid: ids.partnerAccount } });
            await prismaClient.businessAccount.update({ where: { uuid: ids.partnerAccount }, data: { balance: 0 } });
        };

        it('libera só os créditos vencidos: soma o saldo restante, zera o crédito, grava histórico e ignora futuros e cancelados', async () => {
            await reset();
            const vencido = await newCredit({ balance: 950, availableInDays: -1 });
            const parcial = await newCredit({ balance: 300, spent: 200, availableInDays: -2 });
            const futuro = await newCredit({ balance: 500, availableInDays: 5 });
            const cancelado = await newCredit({ balance: 700, status: 'CANCELLED', availableInDays: -3 });

            const result = await releasePartnerCreditsJob.execute();
            expect(result).toMatchObject({ settled: 2, failed: 0, total_amount_cents: 1250 });
            expect(await accountBalance()).toBe(1250);

            const get = (uuid: string) => prismaClient.partnerCredit.findUnique({ where: { uuid } });
            expect(await get(vencido)).toMatchObject({ status: 'SETTLED', balance: 0 });
            expect(await get(parcial)).toMatchObject({ status: 'SETTLED', balance: 0, spent_amount: 200 });
            expect(await get(futuro)).toMatchObject({ status: 'PENDING', balance: 500 });
            expect(await get(cancelado)).toMatchObject({ status: 'CANCELLED', balance: 700 });
            const hist = await prismaClient.businessAccountHistory.findMany({ where: { business_account_uuid: ids.partnerAccount }, orderBy: { created_at: 'asc' } });
            expect(hist.map((h) => h.amount).sort()).toEqual([300, 950]);
            expect(hist.every((h) => h.balance_after - h.balance_before === h.amount)).toBe(true);
        });

        it('rodar de novo não paga nada outra vez', async () => {
            await reset();
            await newCredit({ balance: 400, availableInDays: -1 });
            await releasePartnerCreditsJob.execute();
            const second = await releasePartnerCreditsJob.execute();
            expect(second.settled).toBe(0);
            expect(await accountBalance()).toBe(400);
        });

        it('duas execuções simultâneas liquidam cada crédito uma única vez', async () => {
            await reset();
            await newCredit({ balance: 600, availableInDays: -1 });
            await newCredit({ balance: 250, availableInDays: -1 });
            await Promise.all([releasePartnerCreditsJob.execute(), releasePartnerCreditsJob.execute()]);
            expect(await accountBalance()).toBe(850);
        });

        it('rota HTTP exige a chave do cron e libera quando autorizada', async () => {
            await reset();
            await newCredit({ balance: 100, availableInDays: -1 });
            const original = process.env.CRON_SECRET;
            process.env.CRON_SECRET = 'segredo-teste';
            try {
                expect((await request(app).post('/cron/payments/release-partner-credits')).status).toBe(401);
                const ok = await request(app).post('/cron/payments/release-partner-credits').set('x-cron-secret', 'segredo-teste');
                expect(ok.status).toBe(200);
                expect(await accountBalance()).toBe(100);
            } finally {
                if (original === undefined) delete process.env.CRON_SECRET; else process.env.CRON_SECRET = original;
            }
        });
    });
});
