import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { AppUserInfoEntity } from '../../../modules/AppUser/AppUserManagement/entities/app-user-info.entity';
import { AppUserInfoPrismaRepository } from '../../../modules/AppUser/AppUserManagement/repositories/implementations-user-info/app-user-info-prisma.repository';
import { runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';
import { createTestBusinessInfo } from '../helpers/test-factories';

// Regra: TODO usuário do app nasce com a carteira pessoal "Correct", por qualquer caminho de cadastro.
const repo = new AppUserInfoPrismaRepository();
const now = () => new Date().toISOString();
// CPFs válidos gerados na hora (o cadastro valida os dígitos).
const cpf = (seed: number) => {
    const d = String(100000000 + seed * 7919).slice(0, 9).split('').map(Number);
    for (const len of [9, 10]) {
        const sum = d.slice(0, len).reduce((a, v, i) => a + v * (len + 1 - i), 0);
        d.push(((sum * 10) % 11) % 10);
    }
    return d.join('');
};

describe('E2E - Todo usuário do app nasce com a carteira Correct', () => {
    const hub = process.env.CORRECT_ITEM_UUID as string;
    let hubCreatedHere = false;
    let employerId: string;
    const created: string[] = [];
    let n = 0;

    const entity = async (withDebitBenefit: boolean) => {
        const doc = cpf(++n + 40);
        const uuid = uuidV4();
        created.push(uuid);
        return AppUserInfoEntity.create({
            uuid: new Uuid(uuid), business_info_uuid: new Uuid(employerId), address_uuid: null, document: doc, document2: null, document3: null,
            full_name: `Usuário ${n}`, display_name: null, internal_company_code: `M${n}`, gender: 'masculino', date_of_birth: '01/01/1990', phone: null,
            email: `signup-${uuid}@t.com`, salary: 100000, company_owner: false, status: 'active', function: null, recommendation_code: null,
            is_authenticated: false, marital_status: null, dependents_quantity: 0, user_document_validation_uuid: null, is_employee: true,
            ...(withDebitBenefit ? { debit_benefit_uuid: new Uuid(hub) } : {}),
        } as any);
    };
    const auths: string[] = [];
    const auth = async (u: AppUserInfoEntity) => {
        const a = await prismaClient.userAuth.create({ data: { document: u.document, email: u.email, password: 'h', is_active: true } as any });
        auths.push(a.uuid);
    };
    const wallets = (userUuid: string) => prismaClient.userItem.findMany({ where: { user_info_uuid: userUuid, item_name: 'Correct' } });

    beforeAll(async () => {
        employerId = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador' })).uuid;
        if (!(await prismaClient.item.findUnique({ where: { uuid: hub } }))) {
            hubCreatedHere = true;
            await prismaClient.item.create({ data: { uuid: hub, name: 'Correct', description: 'Correct', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        }
    });

    afterAll(async () => {
        await prismaClient.userItem.deleteMany({ where: { user_info_uuid: { in: created } } });
        await prismaClient.employee.deleteMany({ where: { user_info_uuid: { in: created } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: created } } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: { in: auths } } });
        if (hubCreatedHere) await prismaClient.item.deleteMany({ where: { uuid: hub } });
    });

    it('cadastro pelo próprio usuário (create): carteira criada', async () => {
        const u = await entity(true);
        await auth(u);
        await repo.create(u);
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
    });

    it('cadastro sem informar o benefício de débito: usa o benefício Correct da configuração, e a carteira nasce', async () => {
        const u = await entity(false);
        await auth(u);
        await repo.create(u);
        const w = await wallets(u.uuid.uuid);
        expect(w).toHaveLength(1);
        expect(w[0]).toMatchObject({ item_uuid: hub, balance: 0, status: 'active' });
    });

    it('cadastro pelo empregador (createUserInfoAndEmployee): carteira criada, com ou sem o benefício informado', async () => {
        for (const withDebit of [true, false]) {
            const u = await entity(withDebit);
            await repo.createUserInfoAndEmployee(u, []);
            expect(await wallets(u.uuid.uuid)).toHaveLength(1);
        }
    });

    it('cadastro pelo empregador (createOrUpdateUserInfoByEmployer), sem o benefício informado: carteira criada (antes quebrava)', async () => {
        const u = await entity(false);
        await repo.createOrUpdateUserInfoByEmployer(u);
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
    });

    it('importação por CSV (saveOrUpdateByCSV), usuário novo sem o benefício informado: carteira criada (antes ficava sem)', async () => {
        const u = await entity(false);
        await repo.saveOrUpdateByCSV(u, []);
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
    });

    it('importação por CSV de usuário que já existe sem carteira: a carteira é criada (corrige quem ficou sem)', async () => {
        const u = await entity(true);
        await prismaClient.userInfo.create({ data: { uuid: u.uuid.uuid, document: u.document, full_name: 'Sem carteira', date_of_birth: '01/01/1990', email: u.email, status: 'active', created_at: now() } as any });
        expect(await wallets(u.uuid.uuid)).toHaveLength(0);
        await repo.saveOrUpdateByCSV(u, []);
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
        await repo.saveOrUpdateByCSV(u, []); // de novo: não duplica
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
    });

    it('empregador cadastra quem já tem login no app (createUserInfoandUpdateUserAuthByCSV): carteira criada, com ou sem o benefício informado', async () => {
        for (const withDebit of [true, false]) {
            const u = await entity(withDebit);
            await auth(u);
            await repo.createUserInfoandUpdateUserAuthByCSV(u, []);
            expect(await wallets(u.uuid.uuid)).toHaveLength(1);
        }
    });

    it('relatório de conciliação aponta usuário do app sem carteira Correct', async () => {
        const u = await entity(true);
        await prismaClient.userInfo.create({ data: { uuid: u.uuid.uuid, document: u.document, full_name: 'Sem carteira', date_of_birth: '01/01/1990', email: u.email, status: 'active', created_at: now() } as any });
        const found = (await runReconciliation()).find((f) => f.code === 'USUARIO_SEM_CARTEIRA_CORRECT')!;
        expect(found.samples.map((x: any) => x.uuid)).toContain(u.uuid.uuid);
        await repo.saveOrUpdateByCSV(u, []);
        const after = (await runReconciliation()).find((f) => f.code === 'USUARIO_SEM_CARTEIRA_CORRECT')!;
        expect(after.samples.map((x: any) => x.uuid)).not.toContain(u.uuid.uuid);
    });

    it('sem benefício informado e sem configuração: o cadastro é recusado e nada fica criado (nunca usuário sem carteira)', async () => {
        const saved = process.env.CORRECT_ITEM_UUID;
        delete process.env.CORRECT_ITEM_UUID;
        try {
            for (const run of [
                async (u: AppUserInfoEntity) => { await auth(u); return repo.create(u); },
                async (u: AppUserInfoEntity) => repo.createUserInfoAndEmployee(u, []),
                async (u: AppUserInfoEntity) => repo.createOrUpdateUserInfoByEmployer(u),
                async (u: AppUserInfoEntity) => repo.saveOrUpdateByCSV(u, []),
            ]) {
                const u = await entity(false);
                await expect(run(u)).rejects.toBeTruthy();
                expect(await prismaClient.userInfo.count({ where: { uuid: u.uuid.uuid } })).toBe(0);
            }
        } finally {
            process.env.CORRECT_ITEM_UUID = saved;
        }
    });

    it('usuário existente sem carteira que vira colaborador de uma empresa (createEmployeeAndItems): a carteira é criada', async () => {
        const u = await entity(true);
        await prismaClient.userInfo.create({ data: { uuid: u.uuid.uuid, document: u.document, full_name: 'Existente', date_of_birth: '01/01/1990', email: u.email, status: 'active', created_at: now() } as any });
        await repo.createEmployeeAndItems(u, []);
        expect(await wallets(u.uuid.uuid)).toHaveLength(1);
    });
});
