import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { formatReport, runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';

// Relatório de conciliação: quieto com dados corretos (venda feita pela API) e barulhento quando o banco é estragado.
const now = () => new Date().toISOString();
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);

describe('E2E - Relatório de conciliação', () => {
    const ids: any = { user: uuidV4(), storeUser: uuidV4(), benefit: uuidV4(), wallet: uuidV4(), plan: uuidV4(), cashbackItem: '' };
    let storeId: string; let storeAccountId: string; let correctAccountId: string; let correctCreatedHere = false;
    let storeToken: string;
    let paidTxUuid: string;
    const extraSubs: string[] = []; const extraTxs: string[] = []; const extraCredits: string[] = []; const extraHistory: string[] = [];

    const report = async () => Object.fromEntries((await runReconciliation()).map((f) => [f.code, f]));

    beforeAll(async () => {
        storeId = (await createTestBusinessInfo({ status: 'active' })).uuid;
        storeAccountId = (await prismaClient.businessAccount.create({ data: { business_info_uuid: storeId, balance: 0, status: 'active', created_at: now() } as any })).uuid;
        await prismaClient.businessUser.create({
            data: { uuid: ids.storeUser, business_info_uuid: storeId, name: 'Caixa', user_name: `cx_${ids.storeUser.slice(0, 8)}`, email: `cx-${ids.storeUser}@t.com`, password: 'hash', is_admin: true, permissions: ['all'], status: 'active', created_at: now() } as any,
        });
        await prismaClient.partnerConfig.create({
            data: { business_info_uuid: storeId, main_branch: uuidV4(), partner_category: ['comercio'], items_uuid: [ids.benefit], admin_tax: 25000, marketing_tax: 9500, market_place_tax: 0, use_marketing: false, use_market_place: false, cashback_tax: 50000, created_at: now() } as any,
        });
        const ca = await prismaClient.correctAccount.findFirst();
        if (ca) correctAccountId = ca.uuid;
        else { correctCreatedHere = true; correctAccountId = (await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any })).uuid; }
        await prismaClient.item.create({ data: { uuid: ids.benefit, name: 'Vale', description: 'x', item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Cliente', date_of_birth: '01/01/1990', email: `c-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        await prismaClient.userItem.create({ data: { uuid: ids.wallet, user_info_uuid: ids.user, item_uuid: ids.benefit, item_name: 'Vale', balance: 1_000_000, status: 'active', created_at: now() } as any });
        // o cashback precisa de uma carteira "Correct" do cliente
        const cashbackItem = uuidV4(); ids.cashbackItem = cashbackItem;
        await prismaClient.item.create({ data: { uuid: cashbackItem, name: 'Correct Rec', description: 'x', item_type: 'gratuito', item_category: 'pre_pago', created_at: now() } as any });
        await prismaClient.userItem.create({ data: { uuid: uuidV4(), user_info_uuid: ids.user, item_uuid: cashbackItem, item_name: 'Correct', balance: 0, status: 'active', created_at: now() } as any });
        await prismaClient.subscriptionPlan.create({ data: { uuid: ids.plan, item_uuid: ids.benefit, name: 'P', price: 1000, billing_period: 'MONTHLY', payer_type: 'USER', is_active: true } as any });
        storeToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.storeUser }, business_info_uuid: { uuid: storeId } } as any);

        // venda legítima pela API (token offline)
        const code = 'RECON1';
        await prismaClient.offlineToken.create({ data: { uuid: uuidV4(), token_code: code, user_info_uuid: ids.user, user_item_uuid: ids.wallet, status: 'ACTIVE', expires_at: new Date(Date.now() + 3600_000), sequence_number: 1 } as any });
        const res = await request(app).post('/app-user/transation/offline-token').set('Authorization', `Bearer ${storeToken}`)
            .send({ original_price: 1000, discount_percentage: 0, net_price: 1000, tokenCode: code });
        expect(res.status).toBe(200);
        paidTxUuid = (await prismaClient.transactions.findFirst({ where: { used_offline_token_code: code } }))!.uuid;
    });

    afterAll(async () => {
        const txs = (await prismaClient.transactions.findMany({ where: { OR: [{ favored_business_info_uuid: storeId }, { user_item_uuid: ids.wallet }, { uuid: { in: extraTxs } }] }, select: { uuid: true } })).map((t) => t.uuid);
        await prismaClient.offlineTokenHistory.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItemHistory.deleteMany({ where: { OR: [{ user_item_uuid: ids.wallet }, { related_transaction_uuid: { in: txs } }, { uuid: { in: extraHistory } }] } });
        await prismaClient.businessAccountHistory.deleteMany({ where: { business_account_uuid: storeAccountId } });
        await prismaClient.correctAccountHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        await prismaClient.subscription.deleteMany({ where: { uuid: { in: extraSubs } } });
        await prismaClient.partnerCredit.deleteMany({ where: { uuid: { in: extraCredits } } });
        await prismaClient.offlineToken.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.user } });
        await prismaClient.subscriptionPlan.deleteMany({ where: { uuid: ids.plan } });
        await prismaClient.partnerConfig.deleteMany({ where: { business_info_uuid: storeId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.storeUser } });
        await prismaClient.businessAccount.deleteMany({ where: { uuid: storeAccountId } });
        await prismaClient.item.deleteMany({ where: { name: { in: ['Vale', 'Correct Rec'] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        if (correctCreatedHere) await prismaClient.correctAccount.deleteMany({ where: { uuid: correctAccountId } });
    });

    it('com uma venda normal feita pela API o relatório não acusa nada', async () => {
        const r = await report();
        const problems = Object.values(r).filter((f) => f.count > 0).map((f) => `${f.code}: ${f.count} ${JSON.stringify(f.samples[0])}`);
        expect(problems).toEqual([]);
    });

    it('o texto do relatório mostra OK para o que está certo', async () => {
        const text = formatReport(await runReconciliation());
        expect(text).toContain('OK');
        expect(text).not.toContain('ERRO');
    });

    it('saldo negativo e extrato incoerente são acusados como ERRO', async () => {
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: -5 } });
        const h = uuidV4(); extraHistory.push(h);
        await prismaClient.userItemHistory.create({ data: { uuid: h, user_item_uuid: ids.wallet, event_type: 'ITEM_SPENT', amount: 100, balance_before: 0, balance_after: 50, created_at: new Date() } as any });
        const r = await report();
        expect(r['SALDO_NEGATIVO:user_item'].count).toBe(1);
        expect(r['SALDO_NEGATIVO:user_item'].severity).toBe('erro');
        expect(r['EXTRATO_LINHA_INCOERENTE:user_item'].count).toBe(1);
        expect(r['SALDO_DIFERE_DO_EXTRATO:user_item'].count).toBe(1);
        expect(r['EXTRATO_QUEBRADO:user_item'].count).toBeGreaterThanOrEqual(1);
        // restaura
        await prismaClient.userItemHistory.deleteMany({ where: { uuid: h } });
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: (await prismaClient.userItemHistory.findFirst({ where: { user_item_uuid: ids.wallet }, orderBy: { created_at: 'desc' } }))!.balance_after } });
    });

    it('saldo alterado sem extrato aparece como diferença com o valor exato', async () => {
        const last = (await prismaClient.userItemHistory.findFirst({ where: { user_item_uuid: ids.wallet }, orderBy: { created_at: 'desc' } }))!;
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: last.balance_after + 7 } });
        const r = await report();
        expect(r['SALDO_DIFERE_DO_EXTRATO:user_item'].count).toBe(1);
        expect((r['SALDO_DIFERE_DO_EXTRATO:user_item'].samples[0] as any).diferenca).toBe(7);
        await prismaClient.userItem.update({ where: { uuid: ids.wallet }, data: { balance: last.balance_after } });
    });

    it('venda aprovada sem lançamento no extrato do cliente é acusada', async () => {
        const rows = await prismaClient.userItemHistory.findMany({ where: { related_transaction_uuid: paidTxUuid } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: paidTxUuid } });
        const r = await report();
        expect(r['VENDA_SEM_EXTRATO'].count).toBe(1);
        expect((r['VENDA_SEM_EXTRATO'].samples[0] as any).uuid).toBe(paidTxUuid);
        for (const row of rows) await prismaClient.userItemHistory.create({ data: row as any });
        expect((await report())['VENDA_SEM_EXTRATO'].count).toBe(0);
    });

    it('cobranças e assinaturas pendentes velhas, assinaturas sem fim ou vencidas e créditos atrasados são acusados', async () => {
        const oldPix = uuidV4(); extraTxs.push(oldPix);
        await prismaClient.transactions.create({ data: { uuid: oldPix, favored_user_uuid: ids.user, user_item_uuid: ids.wallet, original_price: 500, net_price: 500, partner_credit_amount: 0, status: 'pending', transaction_type: 'CASH_IN_PIX_USER', provider_tx_id: `rc${uuidV4().replace(/-/g, '')}`, created_at: daysAgo(5).toISOString(), updated_at: now() } as any });
        const newPix = uuidV4(); extraTxs.push(newPix); // recente: não deve contar
        await prismaClient.transactions.create({ data: { uuid: newPix, favored_user_uuid: ids.user, user_item_uuid: ids.wallet, original_price: 500, net_price: 500, partner_credit_amount: 0, status: 'pending', transaction_type: 'CASH_IN_PIX_USER', provider_tx_id: `rc${uuidV4().replace(/-/g, '')}`, created_at: now(), updated_at: now() } as any });
        const oldPos = uuidV4(); extraTxs.push(oldPos);
        await prismaClient.transactions.create({ data: { uuid: oldPos, favored_business_info_uuid: storeId, user_item_uuid: ids.wallet, original_price: 500, net_price: 500, partner_credit_amount: 0, status: 'pending', transaction_type: 'POS_PAYMENT', created_at: daysAgo(1).toISOString(), updated_at: now() } as any });
        const mk = async (data: any) => { const uuid = uuidV4(); extraSubs.push(uuid); await prismaClient.subscription.create({ data: { uuid, subscription_plan_uuid: ids.plan, user_info_uuid: ids.user, ...data } }); };
        await mk({ status: 'PENDING_PAYMENT', created_at: daysAgo(5) });
        await mk({ status: 'ACTIVE', end_date: null });
        await mk({ status: 'ACTIVE', end_date: daysAgo(5) });
        await mk({ status: 'ACTIVE', end_date: new Date(Date.now() + 10 * 86_400_000) }); // saudável: não conta
        const c1 = uuidV4(); const c2 = uuidV4(); extraCredits.push(c1, c2);
        await prismaClient.partnerCredit.create({ data: { uuid: c1, business_account_uuid: storeAccountId, original_transaction_uuid: paidTxUuid, balance: 100, status: 'PENDING', availability_date: daysAgo(5) } as any });
        await prismaClient.partnerCredit.create({ data: { uuid: c2, business_account_uuid: storeAccountId, original_transaction_uuid: paidTxUuid, balance: -1, status: 'PENDING', availability_date: new Date(Date.now() + 86_400_000) } as any });

        const r = await report();
        expect(r['COBRANCA_PIX_PENDENTE_VELHA'].count).toBe(1);
        expect(r['COBRANCA_BALCAO_PENDENTE_VELHA'].count).toBe(1);
        expect(r['ASSINATURA_AGUARDANDO_PIX_VELHA'].count).toBe(1);
        expect(r['ASSINATURA_ATIVA_SEM_FIM'].count).toBe(1);
        expect(r['ASSINATURA_ATIVA_VENCIDA'].count).toBe(1);
        expect(r['CREDITO_LOJA_ATRASADO'].count).toBe(1);
        expect(r['CREDITO_LOJA_INCOERENTE'].count).toBe(1);
        expect(r['CREDITO_LOJA_INCOERENTE'].severity).toBe('erro');
    });

    it('conta Correct negativa aparece só como informação (é permitido pelo estorno de cashback)', async () => {
        const before = (await prismaClient.correctAccount.findUnique({ where: { uuid: correctAccountId } }))!.balance;
        await prismaClient.correctAccount.update({ where: { uuid: correctAccountId }, data: { balance: -10 } });
        const f = (await report())['SALDO_NEGATIVO:correct_account'];
        await prismaClient.correctAccount.update({ where: { uuid: correctAccountId }, data: { balance: before } });
        expect(f.count).toBe(1);
        expect(f.severity).toBe('info');
    });
});
