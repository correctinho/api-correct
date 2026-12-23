import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

describe('E2E - PUT /ecommerce/product/:productId: publicar e despublicar', () => {
    const categoryId = uuidV4();
    const productId = uuidV4();
    const userId = uuidV4();
    let businessId: string;
    let token: string;
    let outroUserId: string;

    const atualizar = (data: Record<string, any>) =>
        request(app).put(`/ecommerce/product/${productId}`).set('Authorization', `Bearer ${token}`).send(data);
    const produtoNoBanco = () => prismaClient.products.findUnique({ where: { uuid: productId } });
    const listaPublica = async () =>
        (await request(app).get(`/ecommerce/business/${businessId}/products`)).body.data.map((p: any) => p.uuid);

    beforeAll(async () => {
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.businessUser.create({
            data: {
                uuid: userId, business_info_uuid: businessId, name: 'Parceiro Produto', user_name: 'parceiro_produto',
                email: 'parceiro-produto@teste.com', password: 'hash', is_admin: true, status: 'active',
            },
        });
        await prismaClient.categories.create({ data: { uuid: categoryId, name: 'Categoria Teste', is_active: true } });
        await prismaClient.products.create({
            data: {
                uuid: productId, category_uuid: categoryId, product_type: 'PHYSICAL', brand: 'Marca', name: 'Produto Rascunho',
                description: 'Descrição', original_price: 5000, promotional_price: 4500, discount: 100000, stock: 10,
                weight: '500', height: '10', width: '10', business_info_uuid: businessId, is_active: false,
                created_by_uuid: userId, updated_by_uuid: userId,
            },
        });
        token = new CompanyAdminJWToken().create({ uuid: { uuid: userId }, business_info_uuid: { uuid: businessId } } as any);
    });

    afterAll(async () => {
        await prismaClient.productHistory.deleteMany({ where: { product_uuid: productId } });
        await prismaClient.products.deleteMany({ where: { uuid: productId } });
        await prismaClient.categories.deleteMany({ where: { uuid: categoryId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [userId, outroUserId].filter(Boolean) } } });
    });

    it('rascunho não aparece na listagem pública', async () => {
        expect(await listaPublica()).not.toContain(productId);
    });

    it('publicar grava no banco e passa a aparecer na listagem pública', async () => {
        const res = await atualizar({ is_active: true });
        expect(res.status).toBe(200);
        expect((await produtoNoBanco())!.is_active).toBe(true);
        expect(await listaPublica()).toContain(productId);
    });

    it('despublicar grava no banco e some da listagem pública', async () => {
        const res = await atualizar({ is_active: false });
        expect(res.status).toBe(200);
        expect((await produtoNoBanco())!.is_active).toBe(false);
        expect(await listaPublica()).not.toContain(productId);
    });

    it('peso, altura e largura também são gravados', async () => {
        const res = await atualizar({ weight: '700', height: '20', width: '30' });
        expect(res.status).toBe(200);
        const produto = await produtoNoBanco();
        expect([produto!.weight, produto!.height, produto!.width]).toEqual(['700', '20', '30']);
    });

    it('outro parceiro não consegue alterar o produto (403)', async () => {
        const outro = await createTestBusinessInfo({ status: 'active' });
        outroUserId = uuidV4();
        await prismaClient.businessUser.create({
            data: {
                uuid: outroUserId, business_info_uuid: outro.uuid, name: 'Outro Parceiro', user_name: 'outro_parceiro',
                email: 'outro-parceiro@teste.com', password: 'hash', is_admin: true, status: 'active',
            },
        });
        const outroToken = new CompanyAdminJWToken().create({ uuid: { uuid: outroUserId }, business_info_uuid: { uuid: outro.uuid } } as any);
        const res = await request(app).put(`/ecommerce/product/${productId}`).set('Authorization', `Bearer ${outroToken}`).send({ is_active: true });
        expect(res.status).toBe(403);
        expect((await produtoNoBanco())!.is_active).toBe(false);
    });
});
