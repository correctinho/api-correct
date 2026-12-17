import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { JWTToken } from '../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';

describe('E2E - Create Correct Admin authorization', () => {
    const adminId = uuidV4();
    const sellerId = uuidV4();
    let adminToken: string;
    let sellerToken: string;

    const newAdmin = (userName: string) => ({
        name: 'Novo Admin',
        userName,
        email: `${userName}@teste.com`,
        password: 'senha-de-teste',
        isAdmin: true
    });

    const tokenFor = (uuid: string) => new JWTToken().create({ uuid: { uuid } } as any);
    const create = (userName: string, token?: string) => {
        const call = request(app).post('/admin');
        if (token) call.set('Authorization', `Bearer ${token}`);
        return call.send(newAdmin(userName));
    };
    const exists = (userName: string) => prismaClient.correctAdmin.findUnique({ where: { userName } });

    beforeAll(async () => {
        await prismaClient.correctAdmin.createMany({
            data: [
                { uuid: adminId, name: 'Admin', userName: 'admin_guard', email: 'admin_guard@teste.com', password: 'x', isAdmin: true },
                { uuid: sellerId, name: 'Seller', userName: 'seller_guard', email: 'seller_guard@teste.com', password: 'x', isAdmin: false }
            ]
        });
        adminToken = tokenFor(adminId);
        sellerToken = tokenFor(sellerId);
    });

    it('should reject a request without login', async () => {
        const response = await create('invasor');

        expect(response.status).toBe(401);
        expect(await exists('invasor')).toBeNull();
    });

    it('should reject an invalid token', async () => {
        const response = await create('invasor_token', 'token-invalido');

        expect(response.status).toBe(401);
        expect(await exists('invasor_token')).toBeNull();
    });

    it('should reject a logged seller', async () => {
        const response = await create('invasor_seller', sellerToken);

        expect(response.status).toBe(403);
        expect(await exists('invasor_seller')).toBeNull();
    });

    it('should let a logged admin create another admin', async () => {
        const response = await create('novo_admin', adminToken);

        expect(response.status).toBe(201);
        expect((await exists('novo_admin'))?.isAdmin).toBe(true);
    });
});
