import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { debitUserItemGuarded } from '../../../infra/databases/money-guards';
import { TransactionOrderPrismaRepository } from '../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';

// Auditoria de pagamentos: cada teste prova (ou descarta) uma suspeita do mapa
// docs/pagamentos/mapa-fluxos-de-dinheiro.md. Valores em centavos.
const repo = new TransactionOrderPrismaRepository();
const now = () => new Date().toISOString();
const rnd = () => Math.floor(Math.random() * 1e11).toString().padStart(11, '0');

describe('E2E - Segurança do dinheiro (auditoria de pagamentos)', () => {
    const ids = {
        address: uuidV4(), user: uuidV4(), business: uuidV4(), account: uuidV4(),
        itemVr: uuidV4(), itemCorrect: uuidV4(), uiVr: uuidV4(), uiCorrect: uuidV4(),
        user2: uuidV4(), ui2: uuidV4(),
    };
    const created: string[] = [];
    let correctAccountUuid: string;

    const setBalance = (uuid: string, balance: number) =>
        prismaClient.userItem.update({ where: { uuid }, data: { balance } });
    const balanceOf = async (uuid: string) =>
        (await prismaClient.userItem.findUnique({ where: { uuid } }))!.balance;

    async function newPendingTx(over: any = {}) {
        const uuid = uuidV4();
        created.push(uuid);
        await prismaClient.transactions.create({
            data: {
                uuid,
                user_item_uuid: ids.uiVr,
                favored_business_info_uuid: ids.business,
                original_price: 800, net_price: 800,
                discount_percentage: 0, fee_percentage: 0, fee_amount: 0,
                partner_credit_amount: 700, platform_net_fee_amount: 100, cashback: 0,
                status: 'pending', transaction_type: 'POS_PAYMENT',
                created_at: now(), updated_at: now(),
                ...over,
            } as any,
        });
        return uuid;
    }
    async function pay(txUuid: string) {
        const entity = await repo.find(new Uuid(txUuid));
        return repo.processSplitPrePaidPaymentTest(entity!, new Uuid(ids.user));
    }

    beforeAll(async () => {
        await prismaClient.address.create({ data: { uuid: ids.address, postal_code: '00000000' } });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountUuid = ca.uuid;
        else {
            correctAccountUuid = uuidV4();
            await prismaClient.correctAccount.create({ data: { uuid: correctAccountUuid, balance: 0, status: 'active', created_at: now() } as any });
        }
        await prismaClient.businessInfo.create({
            data: {
                uuid: ids.business, document: `${rnd()}000`, classification: 'A', colaborators_number: 1,
                status: 'active', phone_1: '11999999999', email: `ms-${ids.business}@t.com`,
                business_type: 'comercio', address_uuid: ids.address, fantasy_name: 'Loja Segurança', created_at: now(),
            } as any,
        });
        await prismaClient.businessAccount.create({
            data: { uuid: ids.account, business_info_uuid: ids.business, balance: 0, status: 'active', created_at: now() } as any,
        });
        for (const [uuid, name, cat] of [[ids.itemVr, 'VR Teste', 'pre_pago'], [ids.itemCorrect, 'Correct', 'pre_pago']]) {
            await prismaClient.item.create({ data: { uuid, name, item_category: cat, description: 'd', item_type: 'produto', created_at: now() } as any });
        }
        for (const [u, doc] of [[ids.user, rnd()], [ids.user2, rnd()]]) {
            await prismaClient.userInfo.create({
                data: { uuid: u, document: doc, full_name: 'Usuário Teste', date_of_birth: '01/01/1990', email: `ms-${u}@t.com`, status: 'active', created_at: now() } as any,
            });
        }
        const ui = (uuid: string, user: string, item: string, name: string, balance: number) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: user, item_uuid: item, item_name: name, balance, status: 'active', created_at: now() } as any });
        await ui(ids.uiVr, ids.user, ids.itemVr, 'VR Teste', 1000);
        await ui(ids.uiCorrect, ids.user, ids.itemCorrect, 'Correct', 0);
        await ui(ids.ui2, ids.user2, ids.itemVr, 'VR Teste', 0);
    });

    afterAll(async () => {
        const items = [ids.uiVr, ids.uiCorrect, ids.ui2];
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: items } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: ids.account } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: created } } });
        await prismaClient.transactions.deleteMany({ where: { OR: [{ uuid: { in: created } }, { favored_business_info_uuid: ids.business }] } });
        await prismaClient.userItem.deleteMany({ where: { uuid: { in: items } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: ids.account } });
        await prismaClient.businessInfo.deleteMany({ where: { uuid: ids.business } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.itemVr, ids.itemCorrect] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.user, ids.user2] } } });
        await prismaClient.address.deleteMany({ where: { uuid: ids.address } });
    });

    describe('F1 - pagamento pré-pago sob concorrência', () => {
        it('duas cobranças diferentes ao mesmo tempo com saldo para só uma: o saldo nunca fica negativo', async () => {
            await setBalance(ids.uiVr, 1000);
            const a = await newPendingTx();
            const b = await newPendingTx();
            const results = await Promise.allSettled([pay(a), pay(b)]);
            const ok = results.filter((r) => r.status === 'fulfilled').length;
            const balance = await balanceOf(ids.uiVr);
            expect(balance).toBeGreaterThanOrEqual(0);
            expect(ok).toBe(1);
            expect(balance).toBe(200);
        });

        it('a mesma cobrança paga duas vezes ao mesmo tempo é debitada uma única vez', async () => {
            await setBalance(ids.uiVr, 5000);
            const before = await prismaClient.businessAccount.findUnique({ where: { uuid: ids.account } });
            const tx = await newPendingTx();
            await Promise.allSettled([pay(tx), pay(tx)]);
            const after = await prismaClient.businessAccount.findUnique({ where: { uuid: ids.account } });
            expect(await balanceOf(ids.uiVr)).toBe(5000 - 800);
            expect(after!.balance - before!.balance).toBe(700);
            const hist = await prismaClient.userItemHistory.count({ where: { related_transaction_uuid: tx } });
            expect(hist).toBeLessThanOrEqual(2); // 1 gasto + 1 cashback
        });
    });

    describe('Débito condicional (usado também pelo checkout do e-commerce)', () => {
        it('três débitos simultâneos de R$ 8 com saldo de R$ 10: só um passa', async () => {
            await setBalance(ids.uiVr, 1000);
            const run = () => prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.uiVr, 800, 'sem saldo'));
            const results = await Promise.allSettled([run(), run(), run()]);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
            expect(await balanceOf(ids.uiVr)).toBe(200);
        });
    });

    describe('Pagamento duplicado e aviso de falha', () => {
        it('o erro do segundo pagamento é marcado como "já processado" (a tela de quem pagou não é derrubada)', async () => {
            await setBalance(ids.uiVr, 5000);
            const tx = await newPendingTx();
            await pay(tx);
            await expect(pay(tx)).rejects.toMatchObject({ statusCode: 409, alreadyProcessed: true });
        });
    });

    describe('F7 - TEI (transferência entre usuários)', () => {
        it('duas transferências simultâneas que juntas excedem o saldo: só uma passa e nada é perdido', async () => {
            await setBalance(ids.uiVr, 1000);
            await setBalance(ids.ui2, 0);
            const dto = {
                payerUserItemUuid: ids.uiVr, payeeUserItemUuid: ids.ui2, amount: 800,
                transactionData: { payerUserInfoUuid: ids.user, payeeUserInfoUuid: ids.user2, description: 'teste' },
            };
            const results = await Promise.allSettled([repo.executeTeiTransfer(dto), repo.executeTeiTransfer(dto)]);
            created.push(...(await prismaClient.transactions.findMany({ where: { favored_user_uuid: ids.user2 }, select: { uuid: true } })).map((t) => t.uuid));
            const payer = await balanceOf(ids.uiVr);
            const payee = await balanceOf(ids.ui2);
            expect(payer + payee).toBe(1000); // dinheiro conservado
            expect(payer).toBeGreaterThanOrEqual(0);
            expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
        });
    });

    describe('F5 - Pix (webhook)', () => {
        async function pixTx(net: number) {
            const txid = `ms${uuidV4().replace(/-/g, '')}`;
            const uuid = uuidV4();
            created.push(uuid);
            await prismaClient.transactions.create({
                data: {
                    uuid, favored_user_uuid: ids.user, user_item_uuid: ids.uiVr, original_price: net, net_price: net,
                    partner_credit_amount: 0, status: 'pending', transaction_type: 'CASH_IN_PIX_USER',
                    provider_tx_id: txid, created_at: now(), updated_at: now(),
                } as any,
            });
            return { txid, uuid };
        }
        const webhook = (txid: string, valor: string) =>
            request(app).post('/webhooks/sicredi-pix').send({
                pix: [{ endToEndId: `E${uuidV4().replace(/-/g, '')}`, txid, valor, horario: now() }],
            });

        it.each(['19.99', '0.29', '1.15', '4.35', '10.10'])('Pix de R$ %s é creditado ao usuário', async (valor) => {
            await setBalance(ids.uiVr, 0);
            const cents = Math.round(parseFloat(valor) * 100);
            const { txid, uuid } = await pixTx(cents);
            await webhook(txid, valor);
            const tx = await prismaClient.transactions.findUnique({ where: { uuid } });
            expect(tx!.status).toBe('success');
            expect(await balanceOf(ids.uiVr)).toBe(cents);
        });

        it('o mesmo aviso de Pix chegando duas vezes ao mesmo tempo credita uma única vez', async () => {
            await setBalance(ids.uiVr, 0);
            const { txid } = await pixTx(1000);
            await Promise.allSettled([webhook(txid, '10.00'), webhook(txid, '10.00')]);
            expect(await balanceOf(ids.uiVr)).toBe(1000);
        });

        describe('chave do webhook (PIX_WEBHOOK_SECRET)', () => {
            const original = process.env.PIX_WEBHOOK_SECRET;
            afterEach(() => {
                if (original === undefined) delete process.env.PIX_WEBHOOK_SECRET;
                else process.env.PIX_WEBHOOK_SECRET = original;
            });

            it('com a chave configurada, chamada sem chave ou com chave errada é recusada e não credita', async () => {
                process.env.PIX_WEBHOOK_SECRET = 'chave-de-teste';
                await setBalance(ids.uiVr, 0);
                const { txid } = await pixTx(1000);
                const body = { pix: [{ endToEndId: 'E1', txid, valor: '10.00', horario: now() }] };
                expect((await request(app).post('/webhooks/sicredi-pix').send(body)).status).toBe(401);
                expect((await request(app).post('/webhooks/sicredi-pix').set('x-webhook-secret', 'errada').send(body)).status).toBe(401);
                expect(await balanceOf(ids.uiVr)).toBe(0);
            });

            it('com a chave correta (header ou ?token=) o Pix é creditado', async () => {
                process.env.PIX_WEBHOOK_SECRET = 'chave-de-teste';
                await setBalance(ids.uiVr, 0);
                const a = await pixTx(1000);
                const r1 = await request(app).post('/webhooks/sicredi-pix').set('x-webhook-secret', 'chave-de-teste')
                    .send({ pix: [{ endToEndId: 'E2', txid: a.txid, valor: '10.00', horario: now() }] });
                expect(r1.status).toBe(200);
                const b = await pixTx(500);
                const r2 = await request(app).post('/webhooks/sicredi-pix?token=chave-de-teste')
                    .send({ pix: [{ endToEndId: 'E3', txid: b.txid, valor: '5.00', horario: now() }] });
                expect(r2.status).toBe(200);
                expect(await balanceOf(ids.uiVr)).toBe(1500);
            });
        });

        it('reenvio do aviso de um Pix já creditado responde sucesso e não credita de novo', async () => {
            await setBalance(ids.uiVr, 0);
            const { txid } = await pixTx(1000);
            expect((await webhook(txid, '10.00')).status).toBe(200);
            expect((await webhook(txid, '10.00')).status).toBe(200);
            expect(await balanceOf(ids.uiVr)).toBe(1000);
        });

        it('aviso de Pix com valor diferente do cobrado não credita', async () => {
            await setBalance(ids.uiVr, 0);
            const { txid } = await pixTx(1000);
            await webhook(txid, '500.00');
            expect(await balanceOf(ids.uiVr)).toBe(0);
        });
    });
});
