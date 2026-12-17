import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { app } from '../../../../app';
import { JWTToken } from '../../../../infra/shared/crypto/token/CorrectAdmin/jwt.token';
import { createTestBusinessInfo } from '../../helpers/test-factories';

describe('E2E - Correct Admin lists app users', () => {
    const adminId = uuidV4();
    const sellerId = uuidV4();
    // 17 usuários; o índice 16 é o cadastro mais recente
    const userIds = Array.from({ length: 17 }, () => uuidV4());
    const documentOf = (index: number) => String(10000000000 + index);
    let adminToken: string;
    let sellerToken: string;

    const tokenFor = (uuid: string) => new JWTToken().create({ uuid: { uuid } } as any);
    const get = (url: string, token?: string) => {
        const call = request(app).get(url);
        if (token) call.set('Authorization', `Bearer ${token}`);
        return call;
    };

    beforeAll(async () => {
        await prismaClient.correctAdmin.createMany({
            data: [
                { uuid: adminId, name: 'Admin', userName: 'admin_list', email: 'admin_list@teste.com', password: 'x', isAdmin: true },
                { uuid: sellerId, name: 'Seller', userName: 'seller_list', email: 'seller_list@teste.com', password: 'x', isAdmin: false }
            ]
        });
        adminToken = tokenFor(adminId);
        sellerToken = tokenFor(sellerId);

        const validation = await prismaClient.userDocumentValidation.create({
            data: {
                document_front_url: 'front.jpg',
                document_front_status: 'approved',
                selfie_url: 'selfie.jpg',
                selfie_status: 'under_analysis'
            }
        });

        await prismaClient.userInfo.createMany({
            data: userIds.map((uuid, index) => ({
                uuid,
                document: documentOf(index),
                full_name: `Usuario ${index}`,
                date_of_birth: '05/01/1990',
                status: 'active',
                user_document_validation_uuid: index === 16 ? validation.uuid : null,
                created_at: `2026-01-${String(index + 1).padStart(2, '0')}T10:00:00`
            }))
        });

        await prismaClient.userAuth.create({
            data: { user_info_uuid: userIds[16], document: documentOf(16), email: 'mais-recente@teste.com', password: 'hash-secreto', transaction_pin: 'pin-secreto' }
        });

        const business = await createTestBusinessInfo({ fantasy_name: 'Empresa Exemplo' });
        await prismaClient.employee.create({
            data: { user_info_uuid: userIds[16], business_info_uuid: business.uuid, job_title: 'Analista', salary: 987654 }
        });
        const item = await prismaClient.item.create({
            data: { name: 'Alimentação', description: 'Teste', item_type: 'gratuito', item_category: 'pre_pago', created_at: '2026-01-01' }
        });
        await prismaClient.userItem.create({
            data: { user_info_uuid: userIds[16], business_info_uuid: business.uuid, item_uuid: item.uuid, item_name: 'Alimentação', balance: 12345, status: 'active' }
        });
    });

    it('should require login', async () => {
        expect((await get('/admin/app-users')).status).toBe(401);
    });

    it.each([
        '/admin/app-users',
        `/admin/app-users/${documentOf(16)}`,
        `/admin/app-users/${userIds[16]}/documents`,
        `/admin/app-users/${userIds[16]}/subscriptions`
    ])('should refuse a seller on %s', async (url) => {
        expect((await get(url, sellerToken)).status).toBe(403);
    });

    it('should return 15 users on the first page, newest first', async () => {
        const response = await get('/admin/app-users', adminToken);

        expect(response.status).toBe(200);
        expect(response.body.data).toHaveLength(15);
        expect(response.body.data[0].document).toBe(documentOf(16));
        expect(response.body.meta).toEqual({ total_records: 17, current_page: 1, limit: 15, total_pages: 2 });
    });

    it('should return the remaining users on page 2 without repeating', async () => {
        const first = await get('/admin/app-users?page=1', adminToken);
        const second = await get('/admin/app-users?page=2', adminToken);

        expect(second.body.data).toHaveLength(2);
        const ids = [...first.body.data, ...second.body.data].map((user: any) => user.uuid);
        expect(new Set(ids).size).toBe(17);
    });

    it('should return an empty page past the end and treat an invalid page as 1', async () => {
        expect((await get('/admin/app-users?page=9', adminToken)).body.data).toEqual([]);
        expect((await get('/admin/app-users?page=abc', adminToken)).body.meta.current_page).toBe(1);
    });

    it('should expose only the list fields', async () => {
        const [newest, other] = (await get('/admin/app-users', adminToken)).body.data;

        expect(newest).toEqual({
            uuid: userIds[16],
            full_name: 'Usuario 16',
            document: documentOf(16),
            email: 'mais-recente@teste.com',
            status: 'active',
            created_at: '2026-01-17T10:00:00',
            documents_status: 'under_analysis'
        });
        expect(other.documents_status).toBe('not_sent');
    });

    it('should bring company and benefits in the user detail', async () => {
        const response = await get(`/admin/app-users/${documentOf(16)}`, adminToken);

        expect(response.status).toBe(200);
        expect(response.body.employments).toEqual([
            expect.objectContaining({ company_name: 'Empresa Exemplo', job_title: 'Analista', status: 'active' })
        ]);
        expect(response.body.benefits).toEqual([
            expect.objectContaining({ name: 'Alimentação', balance: 12345, status: 'active', company_name: 'Empresa Exemplo' })
        ]);
    });

    it('should answer 404 for an unknown CPF', async () => {
        expect((await get('/admin/app-users/99999999999', adminToken)).status).toBe(404);
    });
});
