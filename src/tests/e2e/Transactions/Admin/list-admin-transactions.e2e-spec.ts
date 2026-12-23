import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { newDateF } from '../../../../utils/date';
import { app } from '../../../../app';
import { JWTToken } from '../../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';

// Totais da Central de Transações: só transações concluídas entram, e o repasse
// ao parceiro vem do crédito real na conta dele (não do valor pago pelo usuário).
describe('E2E - Admin transactions list (totais e repasse)', () => {
    let token: string;
    let businessInfoId: string;
    const adminId = uuidV4();
    const ids = { ok: uuidV4(), okDesconto: uuidV4(), cancelada: uuidV4(), pendente: uuidV4() };

    const novaTransacao = (uuid: string, status: any, original: number, net: number, fee: number, cashback: number, repasse: number) =>
        prismaClient.transactions.create({
            data: {
                uuid,
                BusinessInfo: { connect: { uuid: businessInfoId } },
                transaction_type: 'POS_PAYMENT',
                status,
                original_price: original,
                net_price: net,
                platform_net_fee_amount: fee,
                cashback,
                partner_credit_amount: repasse,
                created_at: newDateF(new Date()),
                updated_at: newDateF(new Date()),
            },
        });

    beforeAll(async () => {
        businessInfoId = uuidV4();
        const addressId = uuidV4();
        await prismaClient.address.create({ data: { uuid: addressId, postal_code: '00000000' } });
        await prismaClient.businessInfo.create({
            data: {
                uuid: businessInfoId,
                fantasy_name: 'Parceiro Totais',
                document: `totais-${Date.now()}`,
                business_type: 'comercio',
                status: 'active',
                email: `totais-${Date.now()}@teste.com`,
                classification: 'Comércio',
                colaborators_number: 1,
                address_uuid: addressId,
                phone_1: '11999999999',
                created_at: newDateF(new Date()),
                BusinessAccount: { create: { balance: 0, status: 'active', created_at: newDateF(new Date()) } },
            },
        });

        await prismaClient.correctAdmin.create({
            data: { uuid: adminId, name: 'Admin Totais', userName: 'admin-totais', email: 'admin-totais@correct.com', password: 'hash', isAdmin: true },
        });
        token = new JWTToken().create({ uuid: { uuid: adminId }, userName: 'admin-totais' } as any);

        // R$ 100,00 pagos, taxa 4,00, cashback 1,00 -> parceiro recebeu 95,00
        await novaTransacao(ids.ok, 'success', 10000, 10000, 400, 100, 9500);
        // R$ 48,00 com desconto: usuário pagou 45,60; parceiro recebeu 43,00
        await novaTransacao(ids.okDesconto, 'success', 4800, 4560, 125, 32, 4300);
        // Não concluídas: não podem entrar nos totais
        await novaTransacao(ids.cancelada, 'cancelled', 2000, 2000, 55, 14, 1931);
        await novaTransacao(ids.pendente, 'pending', 3000, 3000, 80, 20, 2900);
    });

    afterAll(async () => {
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: Object.values(ids) } } });
        await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: businessInfoId } });
        await prismaClient.businessInfo.deleteMany({ where: { uuid: businessInfoId } });
        await prismaClient.address.deleteMany({ where: { postal_code: '00000000' } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: adminId } });
    });

    const listar = (query = '') =>
        request(app).get(`/admin/transactions?partner_name=Parceiro Totais${query}`).set('Authorization', `Bearer ${token}`);

    it('soma nos cartões apenas as transações concluídas', async () => {
        const res = await listar();
        expect(res.status).toBe(200);
        expect(res.body.meta.total_records).toBe(4);
        const s = res.body.meta.financial_summary;
        expect(s.total_amount).toBe(148);          // 100,00 + 48,00 (cancelada e pendente ficam de fora)
        expect(s.total_platform_fee).toBe(5.25);   // 4,00 + 1,25
        expect(s.total_cashback).toBe(1.32);       // 1,00 + 0,32
    });

    it('mostra o repasse real ao parceiro, e não o valor pago pelo usuário', async () => {
        const res = await listar();
        const s = res.body.meta.financial_summary;
        expect(s.total_partner_net).toBe(138);     // 95,00 + 43,00
        const comDesconto = res.body.data.find((t: any) => t.uuid === ids.okDesconto);
        expect(comDesconto.net_price).toBe(45.6);
        expect(comDesconto.partner_net_amount).toBe(43);
    });

    it('deixa o repasse nulo quando não há repasse ao parceiro (ex.: recarga)', async () => {
        const recarga = uuidV4();
        await prismaClient.transactions.create({
            data: {
                uuid: recarga,
                BusinessInfo: { connect: { uuid: businessInfoId } },
                transaction_type: 'COMPANY_PRE_PAID_RECHARGE',
                status: 'success',
                original_price: 5000,
                net_price: 5000,
                partner_credit_amount: 5000, // nas recargas o campo guarda o valor do empregador, não repasse
                created_at: newDateF(new Date()),
                updated_at: newDateF(new Date()),
            },
        });
        try {
            const res = await listar();
            const item = res.body.data.find((t: any) => t.uuid === recarga);
            expect(item.partner_net_amount).toBeNull();
        } finally {
            await prismaClient.transactions.deleteMany({ where: { uuid: recarga } });
        }
    });

    it('zera os cartões ao filtrar por status não concluído, mas ainda lista as transações', async () => {
        const res = await listar('&status=cancelled');
        expect(res.status).toBe(200);
        expect(res.body.meta.total_records).toBe(1);
        const s = res.body.meta.financial_summary;
        expect(s.total_amount).toBe(0);
        expect(s.total_platform_fee).toBe(0);
        expect(s.total_cashback).toBe(0);
        expect(s.total_partner_net).toBe(0);
    });

    it('traz o repasse real no detalhe da transação', async () => {
        const res = await request(app).get(`/admin/sales/${ids.okDesconto}/details`).set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
        expect(res.body.financials.partner_net_amount).toBe(4300);
    });
});
