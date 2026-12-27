import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { TransactionOrderPrismaRepository } from '../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';

// Auditoria do estorno de venda (parceiro e admin usam o mesmo método do repositório).
// Estado após uma venda de R$ 10,00: usuário gastou 1000 e recebeu 10 de cashback, loja recebeu 950, plataforma 40.
const repo = new TransactionOrderPrismaRepository();
const now = () => new Date().toISOString();
const rnd = () => Math.floor(Math.random() * 1e11).toString().padStart(11, '0');

describe('E2E - Estorno de venda (auditoria de pagamentos)', () => {
    const ids = {
        address: uuidV4(), partner: uuidV4(), account: uuidV4(), item: uuidV4(), itemCorrect: uuidV4(),
        user: uuidV4(), wallet: uuidV4(), correctWallet: uuidV4(),
    };
    const txs: string[] = [];
    let correctAccountUuid: string;
    let createdCorrectAccount = false;

    const walletBalance = async () => (await prismaClient.userItem.findUnique({ where: { uuid: ids.wallet } }))!.balance;
    const cashbackBalance = async () => (await prismaClient.userItem.findUnique({ where: { uuid: ids.correctWallet } }))!.balance;
    const partnerBalance = async () => (await prismaClient.businessAccount.findUnique({ where: { uuid: ids.account } }))!.balance;
    const platformBalance = async () => (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountUuid } }))!.balance;
    const total = async () => (await walletBalance()) + (await cashbackBalance()) + (await partnerBalance()) + (await platformBalance());

    /** Cria uma venda concluída e deixa os saldos como estariam logo depois dela. */
    async function soldTransaction(credit?: { status: 'PENDING' | 'SETTLED'; balance: number; spent: number }) {
        const uuid = uuidV4();
        txs.push(uuid);
        await prismaClient.transactions.create({
            data: {
                uuid, user_item_uuid: ids.wallet, favored_business_info_uuid: ids.partner,
                original_price: 1000, net_price: 1000, discount_percentage: 0, fee_percentage: 50000,
                fee_amount: 50, platform_net_fee_amount: 40, partner_credit_amount: 950, cashback: 10,
                status: 'success', transaction_type: 'POS_PAYMENT', paid_at: now(), created_at: now(), updated_at: now(),
            } as any,
        });
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: 9000 } });
        await prismaClient.userItem.update({ where: { uuid: ids.correctWallet }, data: { balance: 10 } });
        await prismaClient.correctAccount.update({ where: { uuid: correctAccountUuid }, data: { balance: 40 } });
        if (credit) {
            // pós-pago: a loja tem um crédito, não saldo sacável
            await prismaClient.businessAccount.update({ where: { uuid: ids.account }, data: { balance: credit.status === 'SETTLED' ? 950 : credit.spent > 0 ? 500 : 0 } });
            await prismaClient.partnerCredit.create({
                data: {
                    business_account_uuid: ids.account, original_transaction_uuid: uuid, balance: credit.balance,
                    spent_amount: credit.spent, status: credit.status, availability_date: new Date(Date.now() + 86400000),
                },
            });
        } else {
            await prismaClient.businessAccount.update({ where: { uuid: ids.account }, data: { balance: 950 } });
        }
        return uuid;
    }
    const refund = async (uuid: string) => repo.refundPartnerSale((await repo.find(new Uuid(uuid)))!, 'teste');

    beforeAll(async () => {
        await prismaClient.address.create({ data: { uuid: ids.address, postal_code: '00000000' } });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountUuid = ca.uuid;
        else {
            correctAccountUuid = uuidV4();
            createdCorrectAccount = true;
            await prismaClient.correctAccount.create({ data: { uuid: correctAccountUuid, balance: 0, status: 'active', created_at: now() } as any });
        }
        await prismaClient.businessInfo.create({
            data: {
                uuid: ids.partner, document: `${rnd()}000`, classification: 'A', colaborators_number: 1, status: 'active',
                phone_1: '11999999999', email: `est-${ids.partner}@t.com`, business_type: 'comercio', address_uuid: ids.address,
                fantasy_name: 'Loja Estorno', created_at: now(),
            } as any,
        });
        await prismaClient.businessAccount.create({ data: { uuid: ids.account, business_info_uuid: ids.partner, balance: 0, status: 'active', created_at: now() } as any });
        for (const [uuid, name] of [[ids.item, 'VR Estorno'], [ids.itemCorrect, 'Correct']]) {
            await prismaClient.item.create({ data: { uuid, name, item_category: 'pre_pago', description: 'd', item_type: 'produto', created_at: now() } as any });
        }
        await prismaClient.userInfo.create({
            data: { uuid: ids.user, document: rnd(), full_name: 'Cliente Estorno', date_of_birth: '01/01/1990', email: `est-${ids.user}@t.com`, status: 'active', created_at: now() } as any,
        });
        await prismaClient.userItem.create({ data: { uuid: ids.wallet, user_info_uuid: ids.user, item_uuid: ids.item, item_name: 'VR Estorno', balance: 9000, status: 'active', created_at: now() } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.correctWallet, user_info_uuid: ids.user, item_uuid: ids.itemCorrect, item_name: 'Correct', balance: 10, status: 'active', created_at: now() } as any });
    });

    afterAll(async () => {
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: [ids.wallet, ids.correctWallet] } } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: ids.account } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.partnerCredit.deleteMany({ where: { business_account_uuid: ids.account } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: [ids.item, ids.itemCorrect] } } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: ids.account } });
        await prismaClient.businessInfo.deleteMany({ where: { uuid: ids.partner } });
        await prismaClient.address.deleteMany({ where: { uuid: ids.address } });
        if (createdCorrectAccount) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountUuid } });
    });

    it('estorno normal: usuário recebe de volta, perde o cashback, loja e plataforma devolvem; o dinheiro se conserva', async () => {
        const tx = await soldTransaction();
        const before = await total();
        await refund(tx);
        expect(await walletBalance()).toBe(10000);
        expect(await cashbackBalance()).toBe(0);
        expect(await partnerBalance()).toBe(0);
        expect(await platformBalance()).toBe(0);
        // 9000 + 10 + 950 + 40 = 10000 antes; 10000 + 0 + 0 + 0 depois
        expect(await total()).toBe(before);
        expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('cancelled');
    });

    it('dois estornos simultâneos da mesma venda: só um é executado', async () => {
        const tx = await soldTransaction();
        const results = await Promise.allSettled([refund(tx), refund(tx)]);
        expect(results.filter((r) => r.status === 'fulfilled').length).toBe(1);
        expect(await walletBalance()).toBe(10000);
        expect(await partnerBalance()).toBe(0);
        expect(await platformBalance()).toBe(0);
    });

    it('estorno repetido com a venda já cancelada é recusado e não mexe em saldo', async () => {
        const tx = await soldTransaction();
        const stale = (await repo.find(new Uuid(tx)))!; // cópia lida antes do primeiro estorno
        await repo.refundPartnerSale(stale, 'primeiro');
        const wallet = await walletBalance();
        await expect(repo.refundPartnerSale(stale, 'segundo')).rejects.toMatchObject({ statusCode: 409 });
        expect(await walletBalance()).toBe(wallet);
    });

    it('loja sem saldo para devolver: recusa com 400 e nada muda', async () => {
        const tx = await soldTransaction();
        await prismaClient.businessAccount.update({ where: { uuid: ids.account }, data: { balance: 100 } });
        await expect(refund(tx)).rejects.toMatchObject({ statusCode: 400 });
        expect(await walletBalance()).toBe(9000);
        expect(await partnerBalance()).toBe(100);
        expect((await prismaClient.transactions.findUnique({ where: { uuid: tx } }))!.status).toBe('success');
    });

    it('venda pós-pago com crédito ainda pendente: o crédito é cancelado e o saldo sacável da loja não é tocado', async () => {
        const tx = await soldTransaction({ status: 'PENDING', balance: 950, spent: 0 });
        await prismaClient.businessAccount.update({ where: { uuid: ids.account }, data: { balance: 300 } }); // saldo sacável de outras vendas
        await refund(tx);
        expect(await partnerBalance()).toBe(300);
        expect((await prismaClient.partnerCredit.findFirst({ where: { original_transaction_uuid: tx } }))!.status).toBe('CANCELLED');
        expect(await walletBalance()).toBe(10000);
    });

    it('crédito pendente que a loja já gastou em parte na rede: a parte gasta é cobrada da loja', async () => {
        // crédito original 950; a loja já gastou 450 (restam 500). O estorno devolve 1000 ao usuário e cancela os 500 restantes;
        // os 450 gastos precisam voltar do saldo sacável da loja, senão o dinheiro seria criado.
        const tx = await soldTransaction({ status: 'PENDING', balance: 500, spent: 450 });
        await prismaClient.businessAccount.update({ where: { uuid: ids.account }, data: { balance: 700 } });
        await refund(tx);
        expect(await partnerBalance()).toBe(700 - 450);
        expect((await prismaClient.partnerCredit.findFirst({ where: { original_transaction_uuid: tx } }))!.status).toBe('CANCELLED');
    });

    it('venda pós-pago cujo crédito já foi liberado: devolve do saldo sacável da loja', async () => {
        const tx = await soldTransaction({ status: 'SETTLED', balance: 0, spent: 0 });
        await refund(tx);
        expect(await partnerBalance()).toBe(0);
        expect(await walletBalance()).toBe(10000);
    });
});
