import request from 'supertest';
import { hash } from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { app } from '../../../../app';

describe('E2E - Correct platform users', () => {
    const adminId = uuidV4();
    const sellerId = uuidV4();
    const PASSWORD = 'senha-de-teste';
    let adminToken: string;
    let sellerToken: string;

    const login = (userName: string, password = PASSWORD) => request(app).post('/login').send({ userName, password });
    const call = (method: 'get' | 'post' | 'patch', url: string, token?: string, body?: object) => {
        const req = request(app)[method](url);
        if (token) req.set('Authorization', `Bearer ${token}`);
        return body ? req.send(body) : req;
    };
    const newUser = (userName: string, extra: object = {}) => ({
        name: 'Pessoa Teste', userName, email: `${userName}@teste.com`, password: PASSWORD, isAdmin: false, ...extra
    });

    beforeAll(async () => {
        const password = await hash(PASSWORD, 8);
        await prismaClient.correctAdmin.createMany({
            data: [
                { uuid: adminId, name: 'Admin Principal', userName: 'chefe', email: 'chefe@teste.com', password, isAdmin: true },
                { uuid: sellerId, name: 'Operador Um', userName: 'operador', email: 'operador@teste.com', password, isAdmin: false }
            ]
        });
        adminToken = (await login('chefe')).body.token;
        sellerToken = (await login('operador')).body.token;
    });

    it.each([
        ['get', '/admin/users'],
        ['patch', `/admin/users/${adminId}`],
        ['patch', `/admin/users/${adminId}/password`],
        ['patch', `/admin/users/${adminId}/status`]
    ] as const)('should protect %s %s', async (method, url) => {
        expect((await call(method, url)).status).toBe(401);
        expect((await call(method, url, sellerToken, {})).status).toBe(403);
    });

    it('should list users without the password', async () => {
        const response = await call('get', '/admin/users', adminToken);

        expect(response.status).toBe(200);
        expect(response.body.data[0]).toEqual({
            uuid: adminId, name: 'Admin Principal', userName: 'chefe', email: 'chefe@teste.com', isAdmin: true, isActive: true
        });
        expect(response.body.meta).toEqual({ total_records: 2, current_page: 1, limit: 15, total_pages: 1 });
    });

    it('should keep a single Correct account no matter how many users are created', async () => {
        for (const userName of ['admin_dois', 'admin_tres']) {
            expect((await call('post', '/admin', adminToken, newUser(userName, { isAdmin: true }))).status).toBe(201);
        }
        expect((await call('post', '/admin', adminToken, newUser('operador_dois'))).status).toBe(201);

        expect(await prismaClient.correctAccount.count()).toBe(1);
    });

    it('should not let the database hold a second account', async () => {
        const second = { balance: 0, status: 'active' as const, created_at: '2026-01-01' };

        await expect(prismaClient.correctAccount.create({ data: second })).rejects.toThrow();
        // O CHECK que barra singleton = false só existe na migration; este ambiente usa `db push`
    });

    it.each([
        ['short password', { password: '1234567' }, 400],
        ['invalid e-mail', { email: 'sem-arroba' }, 400],
        ['repeated e-mail', { email: 'CHEFE@teste.com' }, 409],
        ['repeated user name', { userName: 'chefe' }, 409]
    ])('should refuse a %s on creation', async (_label, extra, status) => {
        const response = await call('post', '/admin', adminToken, newUser('recusado', extra));

        expect(response.status).toBe(status);
    });

    it('should edit name, e-mail and profile', async () => {
        const response = await call('patch', `/admin/users/${sellerId}`, adminToken, { name: 'Operador Editado', email: 'novo@teste.com', isAdmin: false });

        expect(response.status).toBe(200);
        expect(response.body).toEqual(expect.objectContaining({ name: 'Operador Editado', email: 'novo@teste.com' }));
    });

    it('should not let admins demote or deactivate themselves', async () => {
        const demote = await call('patch', `/admin/users/${adminId}`, adminToken, { name: 'Admin Principal', email: 'chefe@teste.com', isAdmin: false });
        const deactivate = await call('patch', `/admin/users/${adminId}/status`, adminToken, { isActive: false });

        expect(demote.status).toBe(400);
        expect(deactivate.status).toBe(400);
    });

    it('should answer 404 for an unknown user', async () => {
        expect((await call('patch', `/admin/users/${uuidV4()}/status`, adminToken, { isActive: false })).status).toBe(404);
    });

    it('should replace the password', async () => {
        const response = await call('patch', `/admin/users/${sellerId}/password`, adminToken, { password: 'outra-senha-123' });

        expect(response.status).toBe(200);
        expect((await login('operador')).status).toBe(401);
        expect((await login('operador', 'outra-senha-123')).status).toBe(200);
    });

    it('should cut the access of a deactivated user at once and restore it', async () => {
        expect((await call('get', '/admin/profile', sellerToken)).status).toBe(200);

        await call('patch', `/admin/users/${sellerId}/status`, adminToken, { isActive: false });

        expect((await call('get', '/admin/profile', sellerToken)).status).toBe(401);
        expect((await login('operador', 'outra-senha-123')).status).toBe(401);

        await call('patch', `/admin/users/${sellerId}/status`, adminToken, { isActive: true });

        expect((await call('get', '/admin/profile', sellerToken)).status).toBe(200);
    });
});
