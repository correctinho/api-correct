import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { app } from '../../../app';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { createTestBusinessInfo } from '../helpers/test-factories';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { TransactionOrderPrismaRepository } from '../../../modules/Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';
import { PostpaidRolloverUsecase } from '../../../modules/Company/BusinessItemsDetails/usecases/BusinessPostPaidItemsManagement/postpaid-rollover/postpaid-rollover.usecase';
import { AppUserInfoPrismaRepository } from '../../../modules/AppUser/AppUserManagement/repositories/implementations-user-info/app-user-info-prisma.repository';
import { findInvoiceableSales } from '../../../infra/databases/employer-invoice';
import { canUserItemSpend, debitUserItemGuarded } from '../../../infra/databases/money-guards';
import { ProcessGracePeriodJob } from '../../../modules/CronJobs/Subscriptions/ProcessGracePeriodJob';
import { AppUserItemPrismaRepository } from '../../../modules/AppUser/AppUserManagement/repositories/implementations-user-item/app-user-item-prisma.repository';
import { changePostpaidLimit } from '../../../infra/databases/postpaid-limit';
import { AppUserItemEntity } from '../../../modules/AppUser/AppUserManagement/entities/app-user-item.entity';
import { Uuid } from '../../../@shared/ValueObjects/uuid.vo';
import { runReconciliation } from '../../../modules/Payments/Reconciliation/reconciliation-report';

// Limite do benefício pós-pago: aumento vale na hora, redução só no próximo ciclo, tudo com extrato.
const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
const now = () => new Date().toISOString();

describe('E2E - Limite do pós-pago (aumento na hora, redução no próximo ciclo, sempre com extrato)', () => {
    const ids = {
        item: uuidV4(), prepaidItem: uuidV4(), detail: uuidV4(), group: uuidV4(), rh: uuidV4(),
        ana: uuidV4(), bruno: uuidV4(), carla: uuidV4(), dani: uuidV4(),
        anaItem: uuidV4(), brunoItem: uuidV4(), carlaItem: uuidV4(), daniItem: uuidV4(), prepaidUserItem: uuidV4(), prepaidDetail: uuidV4(), prepaidGroup: uuidV4(), prepaidBrunoItem: uuidV4(),
    };
    const CPFS = ['52998224725', '11144477735', '39053344705', '86288366757'];
    let employer: string; let otherEmployer: string; let storeId: string; let token: string;
    const txs: string[] = [];

    const item = (uuid: string) => prismaClient.userItem.findUniqueOrThrow({ where: { uuid } });
    const history = (uuid: string) => prismaClient.userItemHistory.findMany({ where: { user_item_uuid: uuid }, orderBy: { created_at: 'asc' } });
    const limit = (userItem: string, newLimit: number, t = token) => request(app).patch('/user-item/employer/limit').set(auth(t)).send({ user_item_uuid: userItem, new_limit: newLimit });

    // Estado de partida: Ana gastou R$300 de um limite de R$500 (disponível R$200); Carla bloqueada com R$100 disponíveis.
    async function reset() {
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: [ids.anaItem, ids.brunoItem, ids.carlaItem, ids.daniItem] } } });
        await prismaClient.userItemHistory.deleteMany({ where: { related_transaction_uuid: { in: txs } } });
        await prismaClient.transactions.deleteMany({ where: { uuid: { in: txs } } });
        txs.length = 0;
        const base = { business_info_uuid: employer, group_uuid: ids.group, next_cycle_limit: null as number | null };
        await prismaClient.userItem.update({ where: { uuid: ids.anaItem }, data: { ...base, status: 'active', balance: 20_000, cycle_limit: 50_000 } });
        await prismaClient.userItem.update({ where: { uuid: ids.brunoItem }, data: { ...base, status: 'inactive', balance: 0, cycle_limit: null } });
        await prismaClient.userItem.update({ where: { uuid: ids.carlaItem }, data: { ...base, status: 'blocked', balance: 10_000, cycle_limit: 50_000 } });
        await prismaClient.userItem.update({ where: { uuid: ids.daniItem }, data: { ...base, status: 'active', balance: 50_000, cycle_limit: null } });
        await prismaClient.benefitGroups.update({ where: { uuid: ids.group }, data: { value: 50_000 } });
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: [ids.prepaidUserItem, ids.prepaidBrunoItem] } } });
        await prismaClient.userItem.update({ where: { uuid: ids.prepaidUserItem }, data: { status: 'active', balance: 0, group_uuid: ids.prepaidGroup, cancelled_at: null, cancel_reason: null, cancelling_request_at: null } });
        await prismaClient.userItem.update({ where: { uuid: ids.prepaidBrunoItem }, data: { status: 'inactive', balance: 0 } });
        await prismaClient.employee.updateMany({ where: { business_info_uuid: employer }, data: { status: 'active' } });
    }

    beforeAll(async () => {
        employer = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Empregadora Limite' })).uuid;
        otherEmployer = (await createTestBusinessInfo({ status: 'active', business_type: 'empregador', fantasy_name: 'Outra' })).uuid;
        storeId = (await createTestBusinessInfo({ status: 'active', fantasy_name: 'Loja Limite' })).uuid;
        await prismaClient.businessUser.create({ data: { uuid: ids.rh, business_info_uuid: employer, name: 'RH', user_name: `rh_${ids.rh.slice(0, 8)}`, email: `rh-${ids.rh}@t.com`, password: 'h', is_admin: true, permissions: ['all'], status: 'active' } as any });
        token = new CompanyAdminJWToken().create({ uuid: { uuid: ids.rh }, business_info_uuid: { uuid: employer } } as any);
        await prismaClient.item.create({ data: { uuid: ids.item, name: 'Vale Limite', description: 'x', item_type: 'programa', item_category: 'pos_pago', created_at: now() } as any });
        await prismaClient.item.create({ data: { uuid: ids.prepaidItem, name: 'Vale Pré', description: 'x', item_type: 'programa', item_category: 'pre_pago', created_at: now() } as any });
        await prismaClient.employerItemDetails.create({ data: { uuid: ids.detail, item_uuid: ids.item, business_info_uuid: employer, is_active: true, cycle_start_day: 5, cycle_end_day: 4, created_at: now() } as any });
        await prismaClient.benefitGroups.create({ data: { uuid: ids.group, group_name: 'Padrão', employer_item_details_uuid: ids.detail, value: 50_000, business_info_uuid: employer, is_default: true, created_at: now() } });
        const people: [string, string, string][] = [[ids.ana, CPFS[0], 'Ana'], [ids.bruno, CPFS[1], 'Bruno'], [ids.carla, CPFS[2], 'Carla'], [ids.dani, CPFS[3], 'Dani']];
        for (const [uuid, doc, name] of people) {
            await prismaClient.userInfo.create({ data: { uuid, document: doc, full_name: name, date_of_birth: '01/01/1990', email: `lim-${uuid}@t.com`, status: 'active', created_at: now() } as any });
            await prismaClient.employee.create({ data: { user_info_uuid: uuid, business_info_uuid: employer, status: 'active', created_at: now() } as any });
        }
        await prismaClient.employerItemDetails.create({ data: { uuid: ids.prepaidDetail, item_uuid: ids.prepaidItem, business_info_uuid: employer, is_active: true, created_at: now() } as any });
        await prismaClient.benefitGroups.create({ data: { uuid: ids.prepaidGroup, group_name: 'Pré padrão', employer_item_details_uuid: ids.prepaidDetail, value: 30_000, business_info_uuid: employer, is_default: true, created_at: now() } });
        const ui = (uuid: string, user: string, itemUuid: string, name: string) =>
            prismaClient.userItem.create({ data: { uuid, user_info_uuid: user, item_uuid: itemUuid, item_name: name, balance: 0, status: 'active', business_info_uuid: employer, group_uuid: ids.group, created_at: now() } as any });
        await ui(ids.anaItem, ids.ana, ids.item, 'Vale Limite');
        await ui(ids.brunoItem, ids.bruno, ids.item, 'Vale Limite');
        await ui(ids.carlaItem, ids.carla, ids.item, 'Vale Limite');
        await ui(ids.daniItem, ids.dani, ids.item, 'Vale Limite');
        await ui(ids.prepaidUserItem, ids.ana, ids.prepaidItem, 'Vale Pré');
        await prismaClient.userItem.create({ data: { uuid: ids.prepaidBrunoItem, user_info_uuid: ids.bruno, item_uuid: ids.prepaidItem, item_name: 'Vale Pré', balance: 0, status: 'inactive', business_info_uuid: employer, group_uuid: ids.prepaidGroup, created_at: now() } as any });
    });

    beforeEach(reset);

    afterAll(async () => {
        await reset();
        const all = [ids.anaItem, ids.brunoItem, ids.carlaItem, ids.daniItem, ids.prepaidUserItem, ids.prepaidBrunoItem];
        await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: { in: all } } });
        await prismaClient.userItem.deleteMany({ where: { uuid: { in: all } } });
        await prismaClient.employee.deleteMany({ where: { business_info_uuid: employer } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: { in: [ids.ana, ids.bruno, ids.carla, ids.dani] } } });
        await prismaClient.benefitGroups.deleteMany({ where: { uuid: { in: [ids.group, ids.prepaidGroup] } } });
        await prismaClient.employerItemDetails.deleteMany({ where: { uuid: { in: [ids.detail, ids.prepaidDetail] } } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: ids.rh } });
    });

    describe('troca de limite', () => {
        it('AUMENTO vale na hora: soma a diferença ao saldo (o consumo continua contando) e grava o extrato', async () => {
            const res = await limit(ids.anaItem, 80_000);
            expect(res.status).toBe(200);
            expect(res.body.outcome).toBe('increased');
            const after = await item(ids.anaItem);
            expect(after.balance).toBe(50_000); // 20.000 disponíveis + 30.000 de aumento; os 30.000 gastos seguem contados
            expect(after.cycle_limit).toBe(80_000);
            expect(after.next_cycle_limit).toBeNull();
            const h = await history(ids.anaItem);
            expect(h).toHaveLength(1);
            expect(h[0]).toMatchObject({ event_type: 'BALANCE_ADJUSTMENT', amount: 30_000, balance_before: 20_000, balance_after: 50_000 });
        });

        it('REDUÇÃO não vale na hora: fica agendada, o saldo não muda e não há movimentação de valor', async () => {
            const res = await limit(ids.anaItem, 40_000);
            expect(res.status).toBe(200);
            expect(res.body.outcome).toBe('scheduled');
            expect(res.body.message).toMatch(/próximo ciclo/);
            const after = await item(ids.anaItem);
            expect(after.balance).toBe(20_000);
            expect(after.cycle_limit).toBe(50_000);
            expect(after.next_cycle_limit).toBe(40_000);
            expect(await history(ids.anaItem)).toHaveLength(0);
        });

        it('pedir o limite atual cancela a redução agendada; pedir um aumento também a descarta', async () => {
            await limit(ids.anaItem, 40_000);
            const cancel = await limit(ids.anaItem, 50_000);
            expect(cancel.body.outcome).toBe('schedule_cancelled');
            expect((await item(ids.anaItem)).next_cycle_limit).toBeNull();

            await limit(ids.anaItem, 40_000);
            const up = await limit(ids.anaItem, 60_000);
            expect(up.body.outcome).toBe('increased');
            const after = await item(ids.anaItem);
            expect(after.next_cycle_limit).toBeNull();
            expect(after.balance).toBe(30_000);
        });

        it('mesmo valor sem agendamento não faz nada', async () => {
            const res = await limit(ids.anaItem, 50_000);
            expect(res.body.outcome).toBe('unchanged');
            expect(await history(ids.anaItem)).toHaveLength(0);
        });

        it('recusa: pré-pago, benefício bloqueado/inativo, outra empresa, valor inválido', async () => {
            expect((await limit(ids.prepaidUserItem, 10_000)).status).toBe(400);
            expect((await limit(ids.carlaItem, 90_000)).status).toBe(400); // bloqueado
            expect((await limit(ids.brunoItem, 90_000)).status).toBe(400); // inativo
            expect((await limit(ids.anaItem, -1)).status).toBe(400);
            expect((await limit(ids.anaItem, 100.5)).status).toBe(400);
            const otherUser = uuidV4();
            await prismaClient.businessUser.create({ data: { uuid: otherUser, business_info_uuid: otherEmployer, name: 'RH2', user_name: `rh_${otherUser.slice(0, 8)}`, email: `rh-${otherUser}@t.com`, password: 'h', is_admin: true, permissions: ['all'], status: 'active' } as any });
            const otherToken = new CompanyAdminJWToken().create({ uuid: { uuid: otherUser }, business_info_uuid: { uuid: otherEmployer } } as any);
            expect((await limit(ids.anaItem, 90_000, otherToken)).status).toBe(403);
            await prismaClient.businessUser.delete({ where: { uuid: otherUser } });
            expect((await item(ids.anaItem)).balance).toBe(20_000);
        });

        it('compra simultânea com aumento: nenhuma das duas se perde (saldo = antes - compra + aumento)', async () => {
            await Promise.all([
                prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.anaItem, 5_000, 'sem saldo')),
                prismaClient.$transaction((tx) => changePostpaidLimit(tx, { userItemUuid: ids.anaItem, businessInfoUuid: employer, newLimit: 80_000 })),
                prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.anaItem, 2_000, 'sem saldo')),
            ]);
            expect((await item(ids.anaItem)).balance).toBe(20_000 - 5_000 - 2_000 + 30_000);
        });
    });

    describe('o que a tela do RH enxerga', () => {
        const list = () => request(app).get(`/business/item/details/${ids.item}/collaborators?page=1&limit=50`).set(auth(token));

        it('a lista traz o limite vigente (ou o do grupo, se ainda não definido) e a redução agendada, em centavos', async () => {
            await limit(ids.anaItem, 40_000); // agenda redução
            const res = await list();
            expect(res.status).toBe(200);
            const byUser = (uuid: string) => res.body.collaborators.find((c: any) => c.user_info_uuid === uuid);
            expect(byUser(ids.ana)).toMatchObject({ current_limit: 50_000, next_cycle_limit: 40_000, balance: 200 }); // balance em reais
            expect(byUser(ids.dani)).toMatchObject({ current_limit: 50_000, next_cycle_limit: null }); // sem limite próprio: usa o do grupo
        });

        it('o lote devolve o resumo do que aconteceu (ativados, aumentos, reduções agendadas, sem alteração)', async () => {
            const res = await request(app).patch('/user-item/activate/batch').set(auth(token)).send({
                item_uuid: ids.item,
                users: [
                    { user_info_uuid: ids.ana, custom_value: 800 },   // aumento (ativa)
                    { user_info_uuid: ids.dani, custom_value: 300 },  // redução (agendada)
                    { user_info_uuid: ids.bruno, custom_value: 500 }, // inativo: primeira ativação
                ],
            });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ activated: 1, increased: 1, scheduled: 1, scheduleCancelled: 0, unchanged: 0 });
        });
    });

    describe('virada do ciclo', () => {
        const rollover = () => new PostpaidRolloverUsecase(new TransactionOrderPrismaRepository()).execute({ employer_item_details_uuid: ids.detail });

        it('aplica a redução agendada, mantém o limite próprio e grava LIMIT_RENEWED com a diferença real', async () => {
            await limit(ids.anaItem, 40_000); // agenda 40.000 (disponível hoje: 20.000)
            const r = await rollover();
            expect(r.success).toBe(true);
            const ana = await item(ids.anaItem);
            expect(ana).toMatchObject({ balance: 40_000, cycle_limit: 40_000, next_cycle_limit: null });
            const h = await history(ids.anaItem);
            expect(h).toHaveLength(1);
            expect(h[0]).toMatchObject({ event_type: 'LIMIT_RENEWED', amount: 20_000, balance_before: 20_000, balance_after: 40_000 });
        });

        it('limite próprio (diferente do grupo) é preservado; quem não tem limite definido usa o valor do grupo', async () => {
            await limit(ids.anaItem, 70_000); // aumento na hora: limite 70.000
            await prismaClient.userItem.update({ where: { uuid: ids.anaItem }, data: { balance: 1_000 } }); // gastou quase tudo
            await rollover();
            expect((await item(ids.anaItem)).balance).toBe(70_000); // não volta para 50.000 do grupo
            await prismaClient.userItem.update({ where: { uuid: ids.daniItem }, data: { balance: 10_000 } }); // sem limite definido
            await rollover();
            expect(await item(ids.daniItem)).toMatchObject({ balance: 50_000, cycle_limit: 50_000 });
        });

        it('repetir a virada não duplica nada; bloqueado renova (ao reativar não volta com limite velho), inativo não recebe limite', async () => {
            await rollover();
            const before = await history(ids.anaItem);
            await rollover();
            expect(await history(ids.anaItem)).toHaveLength(before.length);
            expect((await item(ids.carlaItem)).balance).toBe(50_000);
            expect((await item(ids.brunoItem)).balance).toBe(0);
        });

        it('compra feita durante a virada não se perde', async () => {
            await prismaClient.userItem.update({ where: { uuid: ids.anaItem }, data: { balance: 10_000 } });
            await Promise.all([
                rollover(),
                prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.anaItem, 3_000, 'sem saldo')),
            ]);
            const b = (await item(ids.anaItem)).balance;
            expect([50_000, 47_000]).toContain(b); // ordem A: renova e depois compra (47.000); ordem B: compra e depois renova (50.000)
            const h = await history(ids.anaItem);
            const renewed = h.find((x) => x.event_type === 'LIMIT_RENEWED')!;
            expect(renewed.balance_after - renewed.balance_before).toBe(renewed.amount);
        });
    });

    describe('ativação do benefício', () => {
        it('primeira ativação (um a um): o limite entra como crédito com extrato e vira o limite do ciclo', async () => {
            const res = await request(app).patch('/user-item/activate').set(auth(token)).send({ user_info_uuid: ids.bruno, item_uuid: ids.item });
            expect(res.status).toBe(200);
            expect(res.body.balance).toBe(500); // a resposta traz o saldo real gravado (R$ 500,00), não o lido antes
            expect(await item(ids.brunoItem)).toMatchObject({ status: 'active', balance: 50_000, cycle_limit: 50_000 });
            const h = await history(ids.brunoItem);
            expect(h).toHaveLength(1);
            expect(h[0]).toMatchObject({ event_type: 'BENEFIT_CREDITED', amount: 50_000, balance_before: 0, balance_after: 50_000 });
        });

        it('ativação com valor informado usa esse valor como limite', async () => {
            const res = await request(app).patch('/user-item/activate').set(auth(token)).send({ user_info_uuid: ids.bruno, item_uuid: ids.item, custom_value: 300 });
            expect(res.status).toBe(200);
            expect(await item(ids.brunoItem)).toMatchObject({ balance: 30_000, cycle_limit: 30_000 });
        });

        it('reativar um benefício bloqueado NÃO devolve o limite (o consumo do ciclo continua contando)', async () => {
            const res = await request(app).patch('/user-item/activate').set(auth(token)).send({ user_info_uuid: ids.carla, item_uuid: ids.item });
            expect(res.status).toBe(200);
            const carla = await item(ids.carlaItem);
            expect(carla.status).toBe('active');
            expect(carla.balance).toBe(10_000);
            expect(await history(ids.carlaItem)).toHaveLength(0);
        });

        it('em lote: inativo recebe o crédito com extrato, bloqueado só reativa, ativo não é tocado', async () => {
            const res = await request(app).patch('/user-item/activate/batch').set(auth(token)).send({ item_uuid: ids.item, user_info_uuids: [ids.bruno, ids.carla, ids.ana] });
            expect(res.status).toBe(200);
            expect(await item(ids.brunoItem)).toMatchObject({ status: 'active', balance: 50_000, cycle_limit: 50_000 });
            expect((await history(ids.brunoItem)).map((h) => h.event_type)).toEqual(['BENEFIT_CREDITED']);
            expect(await item(ids.carlaItem)).toMatchObject({ status: 'active', balance: 10_000 });
            expect((await item(ids.anaItem)).balance).toBe(20_000);
            expect(await history(ids.anaItem)).toHaveLength(0);
        });

        it('em lote com valor novo para quem já está ativo segue a regra do limite (aumento na hora, redução agendada)', async () => {
            await request(app).patch('/user-item/activate/batch').set(auth(token)).send({ item_uuid: ids.item, users: [{ user_info_uuid: ids.ana, custom_value: 800 }, { user_info_uuid: ids.dani, custom_value: 300 }] });
            expect(await item(ids.anaItem)).toMatchObject({ balance: 50_000, cycle_limit: 80_000 });
            expect(await item(ids.daniItem)).toMatchObject({ balance: 50_000, next_cycle_limit: 30_000 });
        });

        it('pós-pago inativo tem saldo zero, então a ativação sempre gera extrato do crédito', async () => {
            expect((await item(ids.brunoItem)).balance).toBe(0);
            await request(app).patch('/user-item/activate/batch').set(auth(token)).send({ item_uuid: ids.item, user_info_uuids: [ids.bruno] });
            expect((await history(ids.brunoItem))[0]).toMatchObject({ event_type: 'BENEFIT_CREDITED', amount: 50_000 });
        });
    });

    describe('valor do grupo (alteração em escala)', () => {
        const edit = (value: number) => request(app).put('/business-admin/group').set(auth(token)).send({ uuid: ids.group, group_name: 'Padrão', employer_item_details_uuid: ids.detail, value });

        it('aumentar o grupo vale na hora para os membros ativos; reduzir fica agendado para o próximo ciclo', async () => {
            const up = await edit(600); // R$ 600,00
            expect(up.status).toBe(200);
            expect(up.body.members_updated).toMatchObject({ increased: 3, scheduled: 0 }); // Ana, Dani (ativos) e Carla (bloqueada: ao reativar não pode ficar com o limite antigo)
            expect(await item(ids.anaItem)).toMatchObject({ balance: 30_000, cycle_limit: 60_000 });
            expect((await history(ids.anaItem))[0]).toMatchObject({ event_type: 'BALANCE_ADJUSTMENT', amount: 10_000 });

            const down = await edit(400);
            expect(down.body.members_updated).toMatchObject({ increased: 0, scheduled: 3 });
            expect(await item(ids.anaItem)).toMatchObject({ balance: 30_000, cycle_limit: 60_000, next_cycle_limit: 40_000 });
            expect(await item(ids.carlaItem)).toMatchObject({ balance: 20_000, cycle_limit: 60_000, next_cycle_limit: 40_000 });
        });

        it('mudar só o nome do grupo não mexe em ninguém', async () => {
            const res = await request(app).put('/business-admin/group').set(auth(token)).send({ uuid: ids.group, group_name: 'Outro nome', employer_item_details_uuid: ids.detail, value: 500 });
            expect(res.status).toBe(200);
            expect(res.body.members_updated).toEqual({ increased: 0, scheduled: 0, unchanged: 0 });
            expect(await history(ids.anaItem)).toHaveLength(0);
        });
    });

    describe('pré-pago', () => {
        it('ativar pré-pago NÃO credita o valor do grupo: o saldo só entra por recarga (um a um e em lote)', async () => {
            const one = await request(app).patch('/user-item/activate').set(auth(token)).send({ user_info_uuid: ids.bruno, item_uuid: ids.prepaidItem });
            expect(one.status).toBe(200);
            expect(await item(ids.prepaidBrunoItem)).toMatchObject({ status: 'active', balance: 0 });
            expect(await history(ids.prepaidBrunoItem)).toHaveLength(0);
            await prismaClient.userItem.update({ where: { uuid: ids.prepaidBrunoItem }, data: { status: 'inactive' } });
            await request(app).patch('/user-item/activate/batch').set(auth(token)).send({ item_uuid: ids.prepaidItem, user_info_uuids: [ids.bruno] });
            expect(await item(ids.prepaidBrunoItem)).toMatchObject({ status: 'active', balance: 0 });
        });

        it('colaborador demitido com saldo pré-pago continua podendo gastar até zerar; só então o benefício é cancelado', async () => {
            await prismaClient.userItem.update({ where: { uuid: ids.prepaidUserItem }, data: { balance: 5_000 } });
            await new AppUserInfoPrismaRepository().dismissEmployee(ids.ana, employer);
            expect(await item(ids.prepaidUserItem)).toMatchObject({ status: 'to_be_cancelled', balance: 5_000 });

            const job = new ProcessGracePeriodJob(new AppUserItemPrismaRepository());
            await job.execute();
            expect((await item(ids.prepaidUserItem)).status).toBe('to_be_cancelled'); // ainda tem saldo: não cancela

            await prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.prepaidUserItem, 3_000, 'sem saldo'));
            expect(canUserItemSpend((await item(ids.prepaidUserItem)).status)).toBe(true);
            await job.execute();
            expect((await item(ids.prepaidUserItem)).status).toBe('to_be_cancelled'); // sobraram 2.000

            await prismaClient.$transaction((tx) => debitUserItemGuarded(tx, ids.prepaidUserItem, 2_000, 'sem saldo'));
            await job.execute();
            expect((await item(ids.prepaidUserItem)).status).toBe('cancelled'); // zerou: cancela
        });
    });

    describe('extrato consistente (conciliação)', () => {
        it('depois de ativar, trocar limite, editar grupo e virar o ciclo, o saldo bate com o extrato e a conciliação não acusa nada deste colaborador', async () => {
            const eva = uuidV4(); const evaItem = uuidV4();
            await prismaClient.userInfo.create({ data: { uuid: eva, document: '71428793860', full_name: 'Eva', date_of_birth: '01/01/1990', email: `eva-${eva}@t.com`, status: 'active', created_at: now() } as any });
            await prismaClient.employee.create({ data: { user_info_uuid: eva, business_info_uuid: employer, status: 'active', created_at: now() } as any });
            await prismaClient.userItem.create({ data: { uuid: evaItem, user_info_uuid: eva, item_uuid: ids.item, item_name: 'Vale Limite', balance: 0, status: 'inactive', business_info_uuid: employer, group_uuid: ids.group, created_at: now() } as any });
            try {
                await request(app).patch('/user-item/activate').set(auth(token)).send({ user_info_uuid: eva, item_uuid: ids.item });
                await limit(evaItem, 80_000);
                await limit(evaItem, 60_000); // agenda
                await prismaClient.$transaction((tx) => debitUserItemGuarded(tx, evaItem, 10_000, 'sem saldo'));
                await new PostpaidRolloverUsecase(new TransactionOrderPrismaRepository()).execute({ employer_item_details_uuid: ids.detail });
                await request(app).put('/business-admin/group').set(auth(token)).send({ uuid: ids.group, group_name: 'Padrão', employer_item_details_uuid: ids.detail, value: 700 });

                const rows = await history(evaItem);
                // ITEM_SPENT feito direto no helper não gera linha (quem chama é que registra); aqui só conferimos o que as regras do limite gravaram.
                expect(rows.map((r) => r.event_type)).toEqual(['BENEFIT_CREDITED', 'BALANCE_ADJUSTMENT', 'LIMIT_RENEWED', 'BALANCE_ADJUSTMENT']);
                for (let i = 1; i < rows.length; i++) expect(rows[i].balance_before).toBe(rows[i - 1].balance_after - (i === 2 ? 10_000 : 0)); // 10.000 = compra simulada, sem linha
                for (const r of rows) expect(r.balance_after - r.balance_before).toBe(r.amount);

                const findings = await runReconciliation();
                const noExtrato = findings.find((f) => f.code === 'BENEFICIO_COM_SALDO_SEM_EXTRATO')!;
                expect(JSON.stringify(noExtrato.samples)).not.toContain(evaItem);
            } finally {
                await prismaClient.userItemHistory.deleteMany({ where: { user_item_uuid: evaItem } });
                await prismaClient.userItem.delete({ where: { uuid: evaItem } });
                await prismaClient.employee.deleteMany({ where: { user_info_uuid: eva } });
                await prismaClient.userInfo.delete({ where: { uuid: eva } });
            }
        });
    });

    describe('o repositório nunca grava saldo por conta própria', () => {
        it('upsert, update e create ignoram o saldo da entidade; a conciliação acusa benefício com saldo e sem extrato', async () => {
            const repo = new AppUserItemPrismaRepository();
            const orphan = uuidV4();
            await prismaClient.userItem.create({ data: { uuid: orphan, user_info_uuid: ids.dani, item_uuid: ids.prepaidItem, item_name: 'Vale Pré', balance: 7_000, status: 'active', business_info_uuid: employer, group_uuid: ids.prepaidGroup, created_at: now() } as any });
            const stale = (uuid: string) => AppUserItemEntity.hydrate({ uuid: new Uuid(uuid), user_info_uuid: new Uuid(ids.dani), business_info_uuid: new Uuid(employer), item_uuid: new Uuid(ids.prepaidItem), item_name: 'Vale Pré', item_category: 'pre_pago' as any, balance: 99_999, status: 'active' as any, group_uuid: new Uuid(ids.prepaidGroup) });
            try {
                // teste positivo da conciliação: saldo 7.000 sem nenhuma linha de extrato aparece
                const found = (await runReconciliation()).find((f) => f.code === 'BENEFICIO_COM_SALDO_SEM_EXTRATO')!;
                expect(JSON.stringify(found.samples)).toContain(orphan);

                await repo.upsert(stale(orphan));
                expect((await item(orphan)).balance).toBe(7_000);
                await repo.update(stale(orphan));
                expect((await item(orphan)).balance).toBe(7_000);

                const fresh = uuidV4();
                await prismaClient.userItem.delete({ where: { uuid: orphan } });
                await repo.upsert(stale(fresh)); // criação por upsert: nasce zerado
                expect((await item(fresh)).balance).toBe(0);
                await prismaClient.userItem.delete({ where: { uuid: fresh } });
                await repo.create(stale(fresh)); // criação direta: nasce zerado
                expect((await item(fresh)).balance).toBe(0);
                await prismaClient.userItem.delete({ where: { uuid: fresh } });
            } finally {
                await prismaClient.userItem.deleteMany({ where: { user_info_uuid: ids.dani, item_uuid: ids.prepaidItem } });
            }
        });
    });

    describe('demissão', () => {
        it('pós-pago é cancelado, o que já foi vendido continua indo para a fatura e o limite não pode mais ser mexido', async () => {
            const sale = uuidV4();
            txs.push(sale);
            const createdAt = '2026-05-10T12:00:00';
            await prismaClient.correctAccount.findFirst().then(async (c) => { if (!c) await prismaClient.correctAccount.create({ data: { balance: 0, status: 'active', created_at: now() } as any }); });
            await prismaClient.transactions.create({ data: { uuid: sale, user_item_uuid: ids.anaItem, favored_business_info_uuid: storeId, original_price: 30_000, net_price: 30_000, discount_percentage: 0, fee_percentage: 50000, fee_amount: 50, platform_net_fee_amount: 40, partner_credit_amount: 29_950, cashback: 10, status: 'success', transaction_type: 'POS_PAYMENT', paid_at: now(), created_at: createdAt, updated_at: now() } as any });
            await limit(ids.anaItem, 40_000); // redução agendada antes da demissão

            await new AppUserInfoPrismaRepository().dismissEmployee(ids.ana, employer);

            const ana = await item(ids.anaItem);
            expect(ana.status).toBe('cancelled');
            const emp = await prismaClient.employee.findFirstOrThrow({ where: { user_info_uuid: ids.ana, business_info_uuid: employer } });
            expect(emp.status).toBe('inactive');
            const lines = await findInvoiceableSales(prismaClient, employer, ids.item, '2026-05-01T00:00:00', '2026-05-31T23:59:59');
            expect(lines.map((l) => l.transaction_uuid)).toContain(sale);
            expect((await limit(ids.anaItem, 90_000)).status).toBe(400);
            await new PostpaidRolloverUsecase(new TransactionOrderPrismaRepository()).execute({ employer_item_details_uuid: ids.detail });
            expect((await item(ids.anaItem)).balance).toBe(20_000); // cancelado não recebe renovação
        });
    });
});
