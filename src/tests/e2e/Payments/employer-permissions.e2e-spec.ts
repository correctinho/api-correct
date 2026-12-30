import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';

// Permissões do painel do empregador valem também na API (antes só a tela escondia os botões):
// "Gestão de colaboradores" (collaborators) cuida de ativar/bloquear/cancelar/limite/lista; "Financeiro" (finances) cuida de recarga.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('E2E - Permissões do empregador nas rotas de benefício do colaborador', () => {
    const ids = { admin: uuidV4(), people: uuidV4(), fin: uuidV4(), mkt: uuidV4() };
    let employer: string;
    const tokens: Record<string, string> = {};

    beforeAll(async () => {
        employer = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empresa Papéis' })).uuid;
        const mk = async (uuid: string, name: string, isAdmin: boolean, permissions: string[]) => {
            await prismaClient.businessUser.create({ data: { uuid, business_info_uuid: employer, name, user_name: `${name}_${uuid.slice(0, 6)}`, email: `${name}-${uuid}@t.com`, password: 'h', is_admin: isAdmin, permissions } as any });
            tokens[name] = new CompanyAdminJWToken().create({ uuid: { uuid }, business_info_uuid: { uuid: employer } } as any);
        };
        await mk(ids.admin, 'admin', true, ['all']);
        await mk(ids.people, 'people', false, ['collaborators']);
        await mk(ids.fin, 'fin', false, ['finances']);
        await mk(ids.mkt, 'mkt', false, ['marketing']);
    });

    afterAll(async () => {
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: Object.values(ids) } } });
    });

    // Sem o corpo certo a rota responde 400/404/500, nunca 401/403: basta checar que NÃO foi barrada por permissão.
    const people = [
        ['PATCH', '/user-item/activate'],
        ['PATCH', '/user-item/activate/batch'],
        ['PATCH', '/user-item/employer/limit'],
        ['PATCH', '/user-item/employer'],
        ['GET', `/business/item/details/${uuidV4()}/collaborators`],
    ] as const;
    const finance = [
        ['GET', `/user-item/employer/preview-recharge/${uuidV4()}`],
        ['POST', '/user-item/employer/recharge-order'],
    ] as const;
    const call = (m: string, url: string, t?: string) => {
        const r = (request(app) as any)[m.toLowerCase()](url);
        return (t ? r.set(auth(t)) : r).send({});
    };

    it.each(people)('%s %s: sem login 401; Financeiro e Marketing 403; Gestão de colaboradores e administrador passam', async (m, url) => {
        expect((await call(m, url)).status).toBe(401);
        expect((await call(m, url, tokens.fin)).status).toBe(403);
        expect((await call(m, url, tokens.mkt)).status).toBe(403);
        expect([401, 403]).not.toContain((await call(m, url, tokens.people)).status);
        expect([401, 403]).not.toContain((await call(m, url, tokens.admin)).status);
    });

    it.each(finance)('%s %s: sem login 401; Gestão de colaboradores e Marketing 403; Financeiro e administrador passam', async (m, url) => {
        expect((await call(m, url)).status).toBe(401);
        expect((await call(m, url, tokens.people)).status).toBe(403);
        expect((await call(m, url, tokens.mkt)).status).toBe(403);
        expect([401, 403]).not.toContain((await call(m, url, tokens.fin)).status);
        expect([401, 403]).not.toContain((await call(m, url, tokens.admin)).status);
    });
});
