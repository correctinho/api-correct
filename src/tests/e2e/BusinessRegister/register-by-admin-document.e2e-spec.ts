import request from 'supertest';
import { hash } from 'bcryptjs';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';

describe('E2E - POST /business/register/correct: validação dos documentos', () => {
    const adminId = uuidV4();
    let token: string;

    const cadastrar = (dados: Record<string, any>, auth = token) => {
        const req = request(app).post('/business/register/correct');
        if (auth) req.set('Authorization', `Bearer ${auth}`);
        return req.send({
            business_type: 'comercio',
            document: '11222333000181', // CNPJ com dígitos verificadores válidos
            legal_representative_cpf: '52998224725', // CPF válido
            corporate_reason: 'Empresa Teste',
            email: 'doc-teste@teste.com',
            ...dados,
        });
    };
    const existe = (document: string) => prismaClient.businessInfo.findFirst({ where: { document } });

    beforeAll(async () => {
        await prismaClient.correctAdmin.create({
            data: { uuid: adminId, name: 'Admin Doc', userName: 'admin-doc', email: 'admin-doc@teste.com', password: await hash('senha-de-teste', 8), isAdmin: true },
        });
        token = (await request(app).post('/login').send({ userName: 'admin-doc', password: 'senha-de-teste' })).body.token;
    });

    afterAll(async () => {
        await prismaClient.correctAdmin.deleteMany({ where: { uuid: adminId } });
    });

    it('recusa sem login', async () => {
        expect((await cadastrar({}, '')).status).toBe(401);
    });

    it.each(['11111111111111', '12345678000100', '123'])('recusa CNPJ inválido (%s) e não cria nada', async (document) => {
        const res = await cadastrar({ document });
        expect(res.status).toBe(400);
        expect(await existe(document)).toBeNull();
    });

    it('recusa CPF inválido para autônomo', async () => {
        const res = await cadastrar({ business_type: 'autonomo_comercio', document: '11111111111' });
        expect(res.status).toBe(400);
    });

    it('recusa CPF inválido do responsável', async () => {
        const res = await cadastrar({ legal_representative_cpf: '11111111111' });
        expect(res.status).toBe(400);
        expect(await existe('11222333000181')).toBeNull();
    });

    it('com documentos válidos passa da validação de documento', async () => {
        const res = await cadastrar({ document: '11.222.333/0001-81' });
        expect(res.body.error ?? '').not.toMatch(/CNPJ inválido|Invalid Document|Document must/);
    });
});
