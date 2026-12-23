import request from 'supertest';
import { compare, hash } from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { BusinessStatus, BusinessTypeOptions } from '@prisma/client';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { app } from '../../../../app';
import { createTestBusinessInfo } from '../../helpers/test-factories';

describe('E2E - PATCH /admin/business/:uuid/approve', () => {
    const adminId = uuidV4();
    const operadorId = uuidV4();
    let token: string;
    let operadorToken: string;
    const itemIds: string[] = [];

    const aprovar = (uuid: string, admin_email: any, auth = token) => {
        const req = request(app).patch(`/admin/business/${uuid}/approve`);
        if (auth) req.set('Authorization', `Bearer ${auth}`);
        return req.send({ admin_email });
    };
    const novaEmpresa = (tipo: BusinessTypeOptions) =>
        createTestBusinessInfo({ status: BusinessStatus.pending_approval, business_type: tipo });
    const novoBeneficio = async (businessId: string, category: 'pos_pago' | 'pre_pago', cycleEndDay: number | null) => {
        const itemId = uuidV4();
        itemIds.push(itemId);
        await prismaClient.item.create({
            data: { uuid: itemId, name: `Item ${itemId.slice(0, 6)}`, item_category: category, description: 'd', item_type: 'produto', created_at: new Date().toISOString() },
        });
        await prismaClient.employerItemDetails.create({
            data: { item_uuid: itemId, business_info_uuid: businessId, cycle_end_day: cycleEndDay, created_at: new Date().toISOString() },
        });
    };
    const statusDe = async (uuid: string) => (await prismaClient.businessInfo.findUnique({ where: { uuid } }))!.status;
    const usuariosDe = (uuid: string) => prismaClient.businessUser.findMany({ where: { business_info_uuid: uuid } });

    beforeAll(async () => {
        await prismaClient.correctAdmin.create({
            data: { uuid: adminId, name: 'Admin Aprova', userName: 'admin-aprova', email: 'admin-aprova@teste.com', password: await hash('senha-de-teste', 8), isAdmin: true },
        });
        await prismaClient.correctAdmin.create({
            data: { uuid: operadorId, name: 'Operador Aprova', userName: 'operador-aprova', email: 'operador-aprova@teste.com', password: await hash('senha-de-teste', 8), isAdmin: false },
        });
        token = (await request(app).post('/login').send({ userName: 'admin-aprova', password: 'senha-de-teste' })).body.token;
        operadorToken = (await request(app).post('/login').send({ userName: 'operador-aprova', password: 'senha-de-teste' })).body.token;
    });

    afterAll(async () => {
        await prismaClient.employerItemDetails.deleteMany({ where: { item_uuid: { in: itemIds } } });
        await prismaClient.item.deleteMany({ where: { uuid: { in: itemIds } } });
        await prismaClient.businessUser.deleteMany({ where: { email: { contains: '@aprova.teste' } } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [adminId, operadorId] } } });
    });

    it('recusa sem login', async () => {
        const empresa = await novaEmpresa(BusinessTypeOptions.comercio);
        const res = await aprovar(empresa.uuid, 'a@aprova.teste', '');
        expect(res.status).toBe(401);
    });

    it.each([BusinessTypeOptions.empregador, BusinessTypeOptions.empregador_comercio])('operador não aprova empregador (%s): 403 e nada é criado', async (tipo) => {
        const empresa = await novaEmpresa(tipo);
        await novoBeneficio(empresa.uuid, 'pos_pago', 25);
        const res = await aprovar(empresa.uuid, 'rh@aprova.teste', operadorToken);
        expect(res.status).toBe(403);
        expect(res.body.error).toMatch(/administradores/i);
        expect(await statusDe(empresa.uuid)).toBe('pending_approval');
        expect(await usuariosDe(empresa.uuid)).toHaveLength(0);
    });

    it('operador continua aprovando parceiro (comércio)', async () => {
        const empresa = await novaEmpresa(BusinessTypeOptions.comercio);
        const res = await aprovar(empresa.uuid, 'loja-operador@aprova.teste', operadorToken);
        expect(res.status).toBe(200);
        expect(await statusDe(empresa.uuid)).toBe('active');
    });

    it.each(['abc', 'sem-arroba.com', 'a@b', '', '   '])('recusa e-mail inválido "%s" e não cria usuário nem aprova', async (email) => {
        const empresa = await novaEmpresa(BusinessTypeOptions.comercio);
        const res = await aprovar(empresa.uuid, email);
        expect(res.status).toBe(400);
        expect(await statusDe(empresa.uuid)).toBe('pending_approval');
        expect(await usuariosDe(empresa.uuid)).toHaveLength(0);
    });

    it('recusa empregador com benefício pós-pago sem dia de fechamento do ciclo', async () => {
        const empresa = await novaEmpresa(BusinessTypeOptions.empregador);
        await novoBeneficio(empresa.uuid, 'pos_pago', null);
        const res = await aprovar(empresa.uuid, 'rh@aprova.teste');
        expect(res.status).toBe(400);
        expect(res.body.error).toMatch(/fechamento do ciclo/i);
        expect(await statusDe(empresa.uuid)).toBe('pending_approval');
        expect(await usuariosDe(empresa.uuid)).toHaveLength(0);
    });

    it('aprova empregador quando o ciclo está definido e gera senha temporária forte', async () => {
        const empresa = await novaEmpresa(BusinessTypeOptions.empregador);
        await novoBeneficio(empresa.uuid, 'pos_pago', 25);
        await novoBeneficio(empresa.uuid, 'pre_pago', null); // pré-pago não usa ciclo
        const res = await aprovar(empresa.uuid, '  RH@Aprova.Teste ');
        expect(res.status).toBe(200);

        const senha: string = res.body.temporary_password;
        expect(senha).toHaveLength(12);
        expect(senha).toMatch(/[A-Z]/);
        expect(senha).toMatch(/[a-z]/);
        expect(senha).toMatch(/[0-9]/);

        expect(await statusDe(empresa.uuid)).toBe('active');
        const [usuario] = await usuariosDe(empresa.uuid);
        expect(usuario.email).toBe('rh@aprova.teste');
        expect(usuario.status).toBe('pending_password');
        expect(await compare(senha, usuario.password)).toBe(true);
    });

    it('aprova parceiro (comércio) sem exigir benefício de ciclo', async () => {
        const empresa = await novaEmpresa(BusinessTypeOptions.comercio);
        const res = await aprovar(empresa.uuid, 'loja@aprova.teste');
        expect(res.status).toBe(200);
        expect(await statusDe(empresa.uuid)).toBe('active');
    });

    it('gera senhas diferentes a cada aprovação', async () => {
        const [a, b] = await Promise.all([novaEmpresa(BusinessTypeOptions.comercio), novaEmpresa(BusinessTypeOptions.comercio)]);
        const [ra, rb] = [await aprovar(a.uuid, 'a1@aprova.teste'), await aprovar(b.uuid, 'a2@aprova.teste')];
        expect(ra.body.temporary_password).not.toBe(rb.body.temporary_password);
    });
});
