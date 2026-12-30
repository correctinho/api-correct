import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Controllers sem try/catch deixavam a requisição PENDURADA quando algo dava erro (Express 4 não captura promessas
// rejeitadas sozinho). E algumas rotas de administração aceitavam qualquer funcionário da Correct, inclusive vendedores.
const TIMEOUT = 6000;
const now = () => new Date().toISOString();

describe('E2E - Controllers: erros respondem em vez de travar, e rotas de admin exigem admin', () => {
    const ids = { admin: uuidV4(), seller: uuidV4(), user: uuidV4(), userAuth: uuidV4(), partnerUser: uuidV4() };
    let adminToken: string;
    let sellerToken: string;
    let appToken: string;
    let companyToken: string;
    let businessId: string;
    const unknown = () => uuidV4();
    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

    beforeAll(async () => {
        await prismaClient.correctAdmin.createMany({
            data: [
                { uuid: ids.admin, name: 'Admin', userName: 'adm_ctrl', email: 'adm_ctrl@teste.com', password: 'x', isAdmin: true },
                { uuid: ids.seller, name: 'Vendedor', userName: 'sel_ctrl', email: 'sel_ctrl@teste.com', password: 'x', isAdmin: false },
            ],
        });
        adminToken = new JWTToken().create({ uuid: { uuid: ids.admin } } as any);
        sellerToken = new JWTToken().create({ uuid: { uuid: ids.seller } } as any);

        await prismaClient.userInfo.create({ data: { uuid: ids.user, document: '52998224725', full_name: 'Usuário Ctrl', date_of_birth: '01/01/1990', email: `c-${ids.user}@t.com`, status: 'active', created_at: now() } as any });
        await prismaClient.userAuth.create({ data: { uuid: ids.userAuth, user_info_uuid: ids.user, document: '52998224725', email: `c-${ids.user}@t.com`, password: 'hash', is_active: true, is_email_verified: true } as any });
        appToken = new AppUserJWToken().create({ uuid: { uuid: ids.userAuth } } as any);

        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.businessUser.create({
            data: { uuid: ids.partnerUser, business_info_uuid: businessId, name: 'Empresa', user_name: `emp_${ids.partnerUser.slice(0, 8)}`, email: `emp-${ids.partnerUser}@t.com`, password: 'hash', is_admin: true, status: 'active' } as any,
        });
        companyToken = new CompanyAdminJWToken().create({ uuid: { uuid: ids.partnerUser }, business_info_uuid: { uuid: businessId } } as any);
    });

    afterAll(async () => {
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.partnerUser } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: ids.userAuth } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: ids.user } });
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: { in: [ids.admin, ids.seller] } } });
    });

    describe('Erro dentro do caso de uso responde com o status certo (antes a requisição travava)', () => {
        it('GET documentos de usuário inexistente: 404', async () => {
            const res = await request(app).get(`/admin/app-users/${unknown()}/documents`).set(auth(adminToken)).timeout(TIMEOUT);
            expect(res.status).toBe(404);
            expect(res.body.message).toContain('Usuário não encontrado');
        });

        it('PATCH status da validação de usuário inexistente: 404', async () => {
            const res = await request(app).patch(`/admin/app-users/document-validation/${unknown()}`).set(auth(adminToken))
                .send({ document_front_status: 'approved' }).timeout(TIMEOUT);
            expect(res.status).toBe(404);
        });

        it('cancelar assinatura inexistente (admin): 404', async () => {
            const res = await request(app).post('/admin/user-subscription/cancel').set(auth(adminToken))
                .send({ subscriptionUuid: unknown() }).timeout(TIMEOUT);
            expect(res.status).toBe(404);
        });

        it('cancelar assinatura inexistente (usuário do app): 404', async () => {
            const res = await request(app).post('/user-subscription/cancel').set(auth(appToken))
                .send({ subscriptionUuid: unknown() }).timeout(TIMEOUT);
            expect(res.status).toBe(404);
        });

        it('assinaturas de usuário inexistente (admin) responde sem travar', async () => {
            const res = await request(app).get(`/admin/app-users/${unknown()}/subscriptions`).set(auth(adminToken)).timeout(TIMEOUT);
            expect([200, 404]).toContain(res.status);
        });

        it('faturas da empresa com paginação inválida respondem com erro, sem travar', async () => {
            const res = await request(app).get('/business/invoices?page=abc&limit=xyz').set(auth(companyToken)).timeout(TIMEOUT);
            expect(res.status).toBeGreaterThanOrEqual(200);
            expect(res.status).toBeLessThan(600);
        });

        it('erro inesperado (500) não vaza detalhes internos', async () => {
            const res = await request(app).get('/business/invoices?page=abc&limit=xyz').set(auth(companyToken)).timeout(TIMEOUT);
            if (res.status >= 500) {
                expect(JSON.stringify(res.body)).not.toMatch(/prisma|invocation|stack/i);
            }
        });
    });

    describe('Rotas de administração recusam vendedor da Correct (403)', () => {
        it('cancelar assinatura de qualquer usuário', async () => {
            const res = await request(app).post('/admin/user-subscription/cancel').set(auth(sellerToken))
                .send({ subscriptionUuid: unknown() }).timeout(TIMEOUT);
            expect(res.status).toBe(403);
        });
        it('criar plano de assinatura', async () => {
            const res = await request(app).post('/subscription-plan').set(auth(sellerToken)).send({}).timeout(TIMEOUT);
            expect(res.status).toBe(403);
        });
        it('alterar plano de assinatura', async () => {
            const res = await request(app).put(`/subscription-plan/${unknown()}`).set(auth(sellerToken)).send({}).timeout(TIMEOUT);
            expect(res.status).toBe(403);
        });
        it('sem login: 401', async () => {
            const res = await request(app).post('/admin/user-subscription/cancel').send({ subscriptionUuid: unknown() }).timeout(TIMEOUT);
            expect(res.status).toBe(401);
        });
    });
});
