import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { computeInvoiceCycle } from '../../../modules/Invoices/domain/invoice-cycle';
import { generateEmployerInvoicesJob } from '../../../modules/CronJobs/Invoices/GenerateInvoicesJob';
import { getPostpaidConsumptionUsecase } from '../../../modules/Company/BusinessItemsDetails/usecases/BusinessPostPaidItemsManagement/get-postpaid-consumption';
import { TransactionOrderPrismaRepository } from '../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';
import { newDateF } from '../../../utils/date';
import { createInvoiceWithLines, findInvoiceableSales, refundInvoicedSaleToCorrectWallet } from '../../../infra/databases/employer-invoice';
import { PostpaidRolloverUsecase } from '../../../modules/Company/BusinessItemsDetails/usecases/BusinessPostPaidItemsManagement/postpaid-rollover/postpaid-rollover.usecase';

// Fatura do empregador: ciclo correto, "foto" das vendas (uma linha por venda) e estorno depois do fechamento.
const repo = new TransactionOrderPrismaRepository();
const now = () => new Date().toISOString();
const CPFS = ['52998224725', '11144477735', '39053344705'];
// Ciclo "dia 5 a dia 4" fechando em 04/05/2026; a rotina roda em 05/05/2026 06:00 UTC (02:00 em Campo Grande).
const RUN_AT = new Date('2026-05-05T06:00:00Z');

describe('computeInvoiceCycle (cálculo do ciclo, independente do fuso do servidor)', () => {
    it('ciclo dia 5 a 4 em Campo Grande: começa no dia 5 (não no 4), termina 23:59:59 do dia 4', () => {
        const c = computeInvoiceCycle(RUN_AT, 'America/Campo_Grande', 5, 4)!;
        expect(c.start.toISOString()).toBe('2026-04-05T04:00:00.000Z');
        expect(c.end.toISOString()).toBe('2026-05-05T03:59:59.999Z');
        expect(c.due.toISOString()).toBe('2026-05-10T03:59:59.999Z'); // padrão: 5 dias corridos após o fechamento (fim do dia 9)
        expect(c.referenceMonth).toBe('05/2026');
    });
    it('o prazo de vencimento é por empresa: 1 dia, 10 dias, e prazo inválido cai no padrão', () => {
        const due = (d?: number) => computeInvoiceCycle(RUN_AT, 'America/Campo_Grande', 5, 4, d)!.due.toISOString();
        expect(due(1)).toBe('2026-05-06T03:59:59.999Z');
        expect(due(10)).toBe('2026-05-15T03:59:59.999Z');
        expect(due(0)).toBe('2026-05-05T03:59:59.999Z'); // vence no próprio dia do fechamento
        expect(due(-3)).toBe('2026-05-10T03:59:59.999Z');
        expect(due(2.5)).toBe('2026-05-10T03:59:59.999Z');
    });
    it('mesmo ciclo em Brasília (fuso diferente): os limites acompanham o fuso da empresa', () => {
        const c = computeInvoiceCycle(RUN_AT, 'America/Sao_Paulo', 5, 4)!;
        expect(c.start.toISOString()).toBe('2026-04-05T03:00:00.000Z');
        expect(c.end.toISOString()).toBe('2026-05-05T02:59:59.999Z');
    });
    it('fora do dia de fechamento não há ciclo', () => {
        expect(computeInvoiceCycle(new Date('2026-05-06T06:00:00Z'), 'America/Campo_Grande', 5, 4)).toBeNull();
        expect(computeInvoiceCycle(new Date('2026-05-04T06:00:00Z'), 'America/Campo_Grande', 5, 4)).toBeNull();
    });
    it('ciclo dia 1 a 31 fechando em abril (30 dias): fecha no último dia do mês', () => {
        const c = computeInvoiceCycle(new Date('2026-05-01T06:00:00Z'), 'America/Campo_Grande', 1, 31)!;
        expect(c.start.toISOString()).toBe('2026-04-01T04:00:00.000Z');
        expect(c.end.toISOString()).toBe('2026-05-01T03:59:59.999Z');
        expect(c.referenceMonth).toBe('04/2026');
    });
    it('ciclo que atravessa o ano (dia 20 a 19)', () => {
        const c = computeInvoiceCycle(new Date('2027-01-20T06:00:00Z'), 'America/Campo_Grande', 20, 19)!;
        expect(c.start.toISOString()).toBe('2026-12-20T04:00:00.000Z');
        expect(c.end.toISOString()).toBe('2027-01-20T03:59:59.999Z');
        expect(c.referenceMonth).toBe('01/2027');
    });
    it('ciclo dentro do mesmo mês (dia 1 a 15)', () => {
        const c = computeInvoiceCycle(new Date('2026-05-16T06:00:00Z'), 'America/Campo_Grande', 1, 15)!;
        expect(c.start.toISOString()).toBe('2026-05-01T04:00:00.000Z');
        expect(c.end.toISOString()).toBe('2026-05-16T03:59:59.999Z');
    });
});

describe('E2E - Fatura do empregador com linhas e estorno depois do fechamento', () => {
    const hub = process.env.CORRECT_ITEM_UUID as string;
    const ids = {
        itemA: uuidV4(), itemB: uuidV4(), detailA: uuidV4(), detailB: uuidV4(),
        ana: uuidV4(), bruno: uuidV4(), anaItemA: uuidV4(), brunoItemA: uuidV4(), anaItemB: uuidV4(), anaWallet: uuidV4(),
    };
    let employerId: string; let storeId: string; let storeAccountId: string; let correctAccountId: string;
    let hubCreatedHere = false; let correctCreatedHere = false;
    const txs: string[] = [];
    const extraInvoices: string[] = [];

    async function sale(userItem: string, createdAt: string, net: number) {
        const uuid = uuidV4();
        txs.push(uuid);
        await prismaClient.transactions.create({
            data: { uuid, user_item_uuid: userItem, favored_business_info_uuid: storeId, original_price: net, net_price: net, discount_percentage: 0, fee_percentage: 50000, fee_amount: 50, platform_net_fee_amount: 40, partner_credit_amount: net - 50, cashback: 10, status: 'success', transaction_type: 'POS_PAYMENT', paid_at: now(), created_at: createdAt, updated_at: now() } as any,
        });
        return uuid;
    }
    const invoices = () => prismaClient.employerInvoice.findMany({ where: { business_info_uuid: employerId }, include: { Lines: true } });

    async function reset() {
        await prismaClient.employerInvoiceLine.deleteMany({ where: { OR: [{ Invoice: { business_info_uuid: employerId } }, { transaction_uuid: { in: txs } }] } });
        await prismaClient.employerInvoice.deleteMany({ where: { business_info_uuid: employerId } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.partnerCredit.deleteMany({ where: { original_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        txs.length = 0;
        await prismaClient.employerItemDetails.update({ where: { uuid: ids.detailB }, data: { is_active: false } });
        await prismaClient.userItem.update({ where: { uuid: ids.anaItemA }, data: { balance: 50_000 } });
    }

    beforeAll(async () => {
        employerId = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empregadora Teste' })).uuid;
        storeId = (await createTestBusinessInfo({ status: 'active', fantasy_name: 'Loja Teste' })).uuid;
        storeAccountId = (await prismaClient.businessAccount.create({ data: { business_info_uuid: storeId, balance: 0, status: 'active', created_at: now() } as any })).uuid;
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountId = ca.uuid;
        else { correctCreatedHere = true; correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any })).uuid; }
        if (!(await prismaClient.item.findUnique({ where: { uuid: hub } }))) {
            hubCreatedHere = true;
            await prismaClient.item.create({ data: { uuid: hub, name: 'Correct', description: 'Correct', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        }
        for (const [uuid, name] of [[ids.itemA, 'Vale Pós A'], [ids.itemB, 'Vale Pós B']]) {
            await prismaClient.item.create({ data: { uuid, name, description: name, item_type: 'programa', item_category: 'pos_pago', created_at: now() } as any });
        }
        await prismaClient.employerItemDetails.create({ data: { uuid: ids.detailA, item_uuid: ids.itemA, business_info_uuid: employerId, is_active: true, cycle_start_day: 5, cycle_end_day: 4, created_at: now() } as any });
        await prismaClient.employerItemDetails.create({ data: { uuid: ids.detailB, item_uuid: ids.itemB, business_info_uuid: employerId, is_active: false, cycle_start_day: 5, cycle_end_day: 4, created_at: now() } as any });
        for (const [uuid, doc, name] of [[ids.ana, CPFS[0], 'Ana Silva'], [ids.bruno, CPFS[1], 'Bruno Souza']]) {
            await prismaClient.userInfo.create({ data: { uuid, document: doc, full_name: name, date_of_birth: '01/01/1990', email: `inv-${uuid}@t.com`, status: 'active', created_at: now() } as any });
        }
        await prismaClient.employee.create({ data: { user_info_uuid: ids.ana, business_info_uuid: employerId, company_internal_code: 'MAT-123', status: 'active', created_at: now() } as any });
        const ui = (uuid: string, user: string, item: string, name: string, balance: number, business: string | null) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: user, item_uuid: item, item_name: name, balance, status: 'active', business_info_uuid: business, created_at: now() } as any });
        await ui(ids.anaItemA, ids.ana, ids.itemA, 'Vale Pós A', 50_000, employerId);
        await ui(ids.brunoItemA, ids.bruno, ids.itemA, 'Vale Pós A', 50_000, employerId);
        await ui(ids.anaItemB, ids.ana, ids.itemB, 'Vale Pós B', 50_000, employerId);
        await ui(ids.anaWallet, ids.ana, hub, 'Correct', 0, null);
    });

    beforeEach(reset);

    afterAll(async () => {
        await reset();
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: { in: [ids.ana, ids.bruno] } } });
        await prismaClient.employee.deleteMany({ where: { business_info_uuid: employerId } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.ana, ids.bruno] } } });
        await prismaClient.employerItemDetails.deleteMany({ where: { business_info_uuid: employerId } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.itemA, ids.itemB] } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: storeAccountId } });
        if (hubCreatedHere) await prismaClient.item.deleteMany({ where: { uuid: hub } });
        if (correctCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    describe('geração da fatura', () => {
        it('cobra só as vendas do ciclo (05/04 a 04/05, horário de Campo Grande) e grava uma linha por venda', async () => {
            const before = await sale(ids.anaItemA, '2026-04-04T10:00:00', 7000); // último dia do ciclo anterior: não entra
            const a = await sale(ids.anaItemA, '2026-04-05T10:00:00', 1000); // primeiro dia do ciclo
            const b = await sale(ids.brunoItemA, '2026-05-04T22:00:00', 2000);
            const c = await sale(ids.anaItemA, '2026-05-05T00:30:00', 3000); // 23:30 do dia 4 em Campo Grande: ainda é do ciclo
            const after = await sale(ids.anaItemA, '2026-05-05T01:30:00', 5000); // já é do próximo ciclo
            await prismaClient.employerItemDetails.update({ where: { uuid: ids.detailA }, data: { is_active: true } });

            await generateEmployerInvoicesJob.execute(RUN_AT);

            const list = await invoices();
            expect(list).toHaveLength(1);
            const inv = list[0];
            expect(inv.reference_month).toBe('05/2026');
            expect(inv.total_amount).toBe(6000);
            expect(inv.status).toBe('PENDING');
            expect(inv.cycle_start_date.toISOString()).toBe('2026-04-05T04:00:00.000Z');
            expect(inv.cycle_end_date.toISOString()).toBe('2026-05-05T03:59:59.999Z');
            expect(inv.Lines.map((l) => l.transaction_uuid).sort()).toEqual([a, b, c].sort());
            expect(inv.Lines.some((l) => [before, after].includes(l.transaction_uuid))).toBe(false);
            expect(inv.Lines.reduce((s, l) => s + l.amount, 0)).toBe(inv.total_amount);
            const lineA = inv.Lines.find((l) => l.transaction_uuid === a)!;
            expect(lineA).toMatchObject({ employee_name: 'Ana Silva', employee_document: CPFS[0], employee_internal_code: 'MAT-123', item_name: 'Vale Pós A', store_name: 'Loja Teste', amount: 1000, refunded_at: null });
            expect(lineA.sold_at.toISOString()).toBe('2026-04-05T13:00:00.000Z');
        });

        it('o total da fatura é igual ao relatório de consumo do RH para o mesmo período', async () => {
            await sale(ids.anaItemA, '2026-04-10T10:00:00', 1234);
            await sale(ids.brunoItemA, '2026-04-20T10:00:00', 4321);
            await generateEmployerInvoicesJob.execute(RUN_AT);
            const inv = (await invoices())[0];
            const cycle = computeInvoiceCycle(RUN_AT, 'America/Campo_Grande', 5, 4)!;
            const rh = await getPostpaidConsumptionUsecase.execute({ employer_item_details_uuid: ids.detailA, business_info_uuid: employerId, start_date: newDateF(cycle.start), end_date: newDateF(cycle.end) });
            expect(inv.total_amount).toBe(Math.round(rh.total_cycle_used * 100));
            expect(inv.total_amount).toBe(5555);
        });

        it('rodar a rotina de novo, ou várias vezes ao mesmo tempo, não cria fatura nem linha repetida', async () => {
            await sale(ids.anaItemA, '2026-04-10T10:00:00', 1000);
            await Promise.all([generateEmployerInvoicesJob.execute(RUN_AT), generateEmployerInvoicesJob.execute(RUN_AT), generateEmployerInvoicesJob.execute(RUN_AT)]);
            await generateEmployerInvoicesJob.execute(RUN_AT);
            const list = await invoices();
            expect(list).toHaveLength(1);
            expect(list[0].Lines).toHaveLength(1);
            expect(list[0].total_amount).toBe(1000);
        });

        it('dois benefícios pós-pago do mesmo empregador no mesmo ciclo: uma fatura com a soma dos dois', async () => {
            await prismaClient.employerItemDetails.update({ where: { uuid: ids.detailB }, data: { is_active: true } });
            await sale(ids.anaItemA, '2026-04-10T10:00:00', 1000);
            await sale(ids.anaItemB, '2026-04-11T10:00:00', 2500);
            await generateEmployerInvoicesJob.execute(RUN_AT);
            const list = await invoices();
            expect(list).toHaveLength(1);
            expect(list[0].total_amount).toBe(3500);
            expect(list[0].Lines.map((l) => l.item_name).sort()).toEqual(['Vale Pós A', 'Vale Pós B']);
        });

        it('venda que já foi cobrada em outra fatura nunca é cobrada de novo', async () => {
            const old = await sale(ids.anaItemA, '2026-04-10T10:00:00', 1000);
            await sale(ids.anaItemA, '2026-04-12T10:00:00', 2000);
            const prev = await prismaClient.employerInvoice.create({ data: { business_info_uuid: employerId, reference_month: '04/2026', cycle_start_date: new Date('2026-03-04T04:00:00Z'), cycle_end_date: new Date('2026-04-10T03:59:59Z'), due_date: new Date('2026-04-11T03:59:59Z'), total_amount: 1000, status: 'PAID' } });
            extraInvoices.push(prev.uuid);
            await prismaClient.employerInvoiceLine.create({ data: { invoice_uuid: prev.uuid, transaction_uuid: old, user_info_uuid: ids.ana, employee_name: 'Ana Silva', employee_document: CPFS[0], item_name: 'Vale Pós A', sold_at: new Date('2026-04-10T13:00:00Z'), amount: 1000 } });
            await generateEmployerInvoicesJob.execute(RUN_AT);
            const created = (await invoices()).find((i) => i.reference_month === '05/2026')!;
            expect(created.total_amount).toBe(2000);
            expect(created.Lines).toHaveLength(1);
        });

        it('venda estornada entre a leitura das vendas e a gravação da fatura NÃO é cobrada (corrida com o estorno)', async () => {
            const a = await sale(ids.anaItemA, '2026-04-10T10:00:00', 1000);
            const b = await sale(ids.anaItemA, '2026-04-11T10:00:00', 2000);
            const cycle = computeInvoiceCycle(RUN_AT, 'America/Campo_Grande', 5, 4)!;
            const lines = await findInvoiceableSales(prismaClient, employerId, ids.itemA, newDateF(cycle.start), newDateF(cycle.end));
            expect(lines.map((l) => l.transaction_uuid).sort()).toEqual([a, b].sort());
            await prismaClient.transactions.update({ where: { uuid: a }, data: { status: 'cancelled' } }); // o estorno acontece agora
            const result = await createInvoiceWithLines(prismaClient, { business_info_uuid: employerId, reference_month: cycle.referenceMonth, cycle_start_date: cycle.start, cycle_end_date: cycle.end, due_date: cycle.due }, lines);
            expect(result.created).toBe(true);
            const inv = (await invoices())[0];
            expect(inv.total_amount).toBe(2000);
            expect(inv.Lines.map((l) => l.transaction_uuid)).toEqual([b]);
        });

        it('rodar a rotina de novo no mesmo ciclo não renova o limite outra vez', async () => {
            await sale(ids.anaItemA, '2026-04-10T10:00:00', 1000);
            const rollover = jest.spyOn(PostpaidRolloverUsecase.prototype, 'execute');
            try {
                await generateEmployerInvoicesJob.execute(RUN_AT);
                expect(rollover).toHaveBeenCalledTimes(1);
                await generateEmployerInvoicesJob.execute(RUN_AT);
                await generateEmployerInvoicesJob.execute(RUN_AT);
                expect(rollover).toHaveBeenCalledTimes(1); // fatura já existia: limite não é devolvido de novo
            } finally {
                rollover.mockRestore();
            }
        });

        describe('pedido de e-commerce com fundos retidos (status pendente) no fechamento do ciclo', () => {
            // O limite do colaborador já foi usado na compra; a venda só vira "aprovada" na entrega, depois do fechamento.
            async function heldOrderSale(net: number, custody: 'HELD' | 'RELEASED' | 'REFUNDED' | null, createdAt = '2026-04-10T10:00:00') {
                const tx = await sale(ids.anaItemA, createdAt, net);
                await prismaClient.transactions.update({ where: { uuid: tx }, data: { status: 'pending', paid_at: null } });
                const order = await prismaClient.ecommerceOrder.create({ data: { user_info_uuid: ids.ana, business_info_uuid: storeId, transaction_uuid: tx, status: 'AWAITING_STORE_CONFIRMATION', total_items_amount: net, freight_amount: 0 } as any });
                orders.push(order.uuid);
                if (custody) await prismaClient.ecommerceOrderCustody.create({ data: { ecommerce_order_uuid: order.uuid, transaction_uuid: tx, user_item_uuid: ids.anaItemA, amount_held: net, status: custody } });
                return tx;
            }
            const orders: string[] = [];
            afterEach(async () => {
                await prismaClient.ecommerceOrderCustody.deleteMany({ where: { ecommerce_order_uuid: { in: orders } } });
                await prismaClient.ecommerceOrder.deleteMany({ where: { uuid: { in: orders } } });
                orders.length = 0;
            });

            it('venda retida (custódia HELD) dentro do ciclo é cobrada, pelo valor total debitado', async () => {
                const held = await heldOrderSale(4000, 'HELD');
                await generateEmployerInvoicesJob.execute(RUN_AT);
                const inv = (await invoices())[0];
                expect(inv.total_amount).toBe(4000);
                expect(inv.Lines.map((l) => l.transaction_uuid)).toEqual([held]);
            });

            it('depois de cobrada, a entrega (venda vira aprovada) não cobra de novo, e o cancelamento devolve na carteira Correct', async () => {
                const held = await heldOrderSale(4000, 'HELD');
                await generateEmployerInvoicesJob.execute(RUN_AT);
                await prismaClient.transactions.update({ where: { uuid: held }, data: { status: 'success' } });
                await prismaClient.ecommerceOrderCustody.updateMany({ where: { transaction_uuid: held }, data: { status: 'RELEASED' } });
                await generateEmployerInvoicesJob.execute(new Date('2026-06-05T06:00:00Z')); // ciclo seguinte
                expect((await invoices()).flatMap((i) => i.Lines).filter((l) => l.transaction_uuid === held)).toHaveLength(1);
                expect((await invoices())).toHaveLength(1);
            });

            it('pedido retido que depois é cancelado (venda faturada): valor volta na carteira Correct, limite intacto', async () => {
                const held = await heldOrderSale(4000, 'HELD');
                await generateEmployerInvoicesJob.execute(RUN_AT);
                await prismaClient.userItem.update({ where: { uuid: ids.anaWallet }, data: { balance: 0 } });
                const { refundOrder } = await import('../../../modules/Ecommerce/Orders/services/order-settlement');
                const orderUuid = orders[0];
                await prismaClient.$transaction((t) => refundOrder(t, orderUuid, 'STORE_REJECTED' as any));
                expect(await prismaClient.userItem.findUnique({ where: { uuid: ids.anaWallet } }).then((w) => w!.balance)).toBe(4000);
                expect(await prismaClient.userItem.findUnique({ where: { uuid: ids.anaItemA } }).then((w) => w!.balance)).toBe(50_000);
                const line = await prismaClient.employerInvoiceLine.findUnique({ where: { transaction_uuid: held } });
                expect(line).toMatchObject({ refunded_amount: 4000 });
            });

            it('pendente SEM custódia, ou com custódia já devolvida, não é cobrada (o limite não está comprometido)', async () => {
                await heldOrderSale(1000, null, '2026-04-11T10:00:00');
                await heldOrderSale(2000, 'REFUNDED', '2026-04-12T10:00:00');
                await generateEmployerInvoicesJob.execute(RUN_AT);
                expect(await invoices()).toHaveLength(0);
            });

            it('usuário avulso (sem empregador, só a carteira Correct) nunca entra na fatura', async () => {
                const tx = await sale(ids.anaWallet, '2026-04-10T10:00:00', 7000); // compra paga com a carteira Correct
                await generateEmployerInvoicesJob.execute(RUN_AT);
                expect(await invoices()).toHaveLength(0);
                expect(await prismaClient.employerInvoiceLine.count({ where: { transaction_uuid: tx } })).toBe(0);
            });
        });

        it('sem vendas no ciclo não gera fatura', async () => {
            await generateEmployerInvoicesJob.execute(RUN_AT);
            expect(await invoices()).toHaveLength(0);
        });
    });

    describe('estorno depois do fechamento do ciclo', () => {
        async function invoicedSale(net = 1000) {
            const tx = await sale(ids.anaItemA, '2026-04-10T10:00:00', net);
            await generateEmployerInvoicesJob.execute(RUN_AT);
            // estado logo depois da venda: a loja tem crédito pendente, a Correct tem a taxa, a cliente tem o cashback
            await prismaClient.partnerCredit.create({ data: { business_account_uuid: storeAccountId, original_transaction_uuid: tx, balance: net - 50, spent_amount: 0, status: 'PENDING', availability_date: new Date(Date.now() + 86_400_000) } as any });
            await prismaClient.correctAccount.update({ where: { uuid: correctAccountId }, data: { balance: 40 } });
            await prismaClient.userItem.update({ where: { uuid: ids.anaWallet }, data: { balance: 10 } });
            return tx;
        }
        const refund = async (tx: string) => repo.refundPartnerSale((await repo.find(new Uuid(tx)))!, 'teste');
        const bal = async (uuid: string) => (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;

        it('valor vai para a carteira Correct do colaborador (com extrato), não para o limite, e a fatura não muda', async () => {
            const tx = await invoicedSale();
            const invBefore = (await invoices())[0];
            await refund(tx);

            expect(await bal(ids.anaItemA)).toBe(50_000); // limite do pós-pago intocado
            expect(await bal(ids.anaWallet)).toBe(10 + 1000 - 10); // cashback de 10 sai, estorno de 1000 entra
            const history = await prismaClient.userItemHistory.findMany({ where: { user_item_uuid: ids.anaWallet, related_transaction_uuid: tx }, orderBy: { created_at: 'asc' } });
            const refundRow = history.find((h) => h.event_type === 'REFUND_RECEIVED')!;
            expect(refundRow).toMatchObject({ amount: 1000, balance_before: 10, balance_after: 1010 });
            expect(history.find((h) => h.event_type === 'BALANCE_ADJUSTMENT')).toMatchObject({ amount: -10, balance_before: 1010, balance_after: 1000 });
            expect(await prismaClient.userItemHistory.count({ where: { user_item_uuid: ids.anaItemA, related_transaction_uuid: tx, event_type: 'REFUND_RECEIVED' } })).toBe(0);

            const invAfter = (await invoices())[0];
            expect(invAfter.total_amount).toBe(invBefore.total_amount);
            expect(invAfter.Lines).toHaveLength(1);
            expect(invAfter.Lines[0].amount).toBe(1000);
            expect(invAfter.Lines[0].refunded_amount).toBe(1000);
            expect(invAfter.Lines[0].refunded_at).toBeTruthy();
            expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('cancelled');
        });

        it('estorno repetido: recusado e o colaborador não recebe duas vezes', async () => {
            const tx = await invoicedSale();
            const stale = (await repo.find(new Uuid(tx)))!;
            await repo.refundPartnerSale(stale, 'primeiro');
            const wallet = await bal(ids.anaWallet);
            await expect(repo.refundPartnerSale(stale, 'segundo')).rejects.toMatchObject({ statusCode: 409 });
            expect(await bal(ids.anaWallet)).toBe(wallet);
        });

        it('dois estornos simultâneos: só um é executado', async () => {
            const tx = await invoicedSale();
            const results = await Promise.allSettled([refund(tx), refund(tx)]);
            expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
            expect(await bal(ids.anaWallet)).toBe(1000);
        });

        it('a devolução na carteira se protege sozinha: chamada duas vezes para a mesma linha, só a primeira credita', async () => {
            const tx = await invoicedSale();
            const line = (await prismaClient.employerInvoiceLine.findUnique({ where: { transaction_uuid: tx } }))!;
            const params = { userInfoUuid: ids.ana, transactionUuid: tx, invoiceLineUuid: line.uuid, amount: 1000 };
            await prismaClient.$transaction((t) => refundInvoicedSaleToCorrectWallet(t, params));
            await expect(prismaClient.$transaction((t) => refundInvoicedSaleToCorrectWallet(t, params))).rejects.toMatchObject({ statusCode: 409 });
            expect(await bal(ids.anaWallet)).toBe(10 + 1000);
        });

        it('colaborador sem carteira Correct: ela é criada e recebe o valor (nada se perde)', async () => {
            const tx = await invoicedSale();
            await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: ids.anaWallet } });
            await prismaClient.userItem.delete({ where: { uuid: ids.anaWallet } });
            await refund(tx);
            const wallet = await prismaClient.userItem.findFirst({ where: { user_info_uuid: ids.ana, item_name: 'Correct' } });
            expect(wallet).toBeTruthy();
            expect(await prismaClient.userItemHistory.count({ where: { user_item_uuid: wallet!.uuid, event_type: 'REFUND_RECEIVED', amount: 1000 } })).toBe(1);
            // recria a carteira do teste para os próximos
            await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: wallet!.uuid } });
            await prismaClient.userItem.delete({ where: { uuid: wallet!.uuid } });
            await prismaClient.userItem.create({ data: { uuid: ids.anaWallet, user_info_uuid: ids.ana, item_uuid: hub, item_name: 'Correct', balance: 0, status: 'active', created_at: now() } as any });
        });

        it('venda do ciclo ainda aberto (sem fatura): o limite volta como antes, a carteira não recebe', async () => {
            const tx = await sale(ids.anaItemA, '2026-05-10T10:00:00', 1000);
            await prismaClient.partnerCredit.create({ data: { business_account_uuid: storeAccountId, original_transaction_uuid: tx, balance: 950, spent_amount: 0, status: 'PENDING', availability_date: new Date(Date.now() + 86_400_000) } as any });
            await prismaClient.correctAccount.update({ where: { uuid: correctAccountId }, data: { balance: 40 } });
            await prismaClient.userItem.update({ where: { uuid: ids.anaWallet }, data: { balance: 10 } });
            await refund(tx);
            expect(await bal(ids.anaItemA)).toBe(51_000);
            expect(await bal(ids.anaWallet)).toBe(0); // só perdeu o cashback
        });
    });
});
