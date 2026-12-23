import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { AppUserJWToken } from '../../../infra/shared/crypto/token/AppUser/jwt.token';
import { CompanyAdminJWToken } from '../../../infra/shared/crypto/token/CompanyAdmin/jwt.token';
import { createTestBusinessInfo } from '../helpers/test-factories';

const diaDaqui = (dias: number) => new Date(Date.now() - 3 * 3600 * 1000 + dias * 86400000).toISOString().slice(0, 10);

describe('E2E - Agendamento de serviço: pedido do usuário e horários do parceiro', () => {
    const userInfoId = uuidV4();
    const authId = uuidV4();
    const categoryId = uuidV4();
    const servicoId = uuidV4();
    const fisicoId = uuidV4();
    const partnerUserId = uuidV4();
    const otherUserId = uuidV4();
    let businessId: string;
    let otherBusinessId: string;
    let userToken: string;
    let partnerToken: string;
    let otherToken: string;
    let requestId: string;

    const solicitar = (body: Record<string, any>, auth = userToken) =>
        request(app).post('/service-scheduling').set('Authorization', `Bearer ${auth}`).send(body);
    const janela = (date: string, period = 'MORNING') => ({ date, period });

    beforeAll(async () => {
        businessId = (await createTestBusinessInfo({ status: 'active' })).uuid;
        otherBusinessId = (await createTestBusinessInfo({ status: 'active' })).uuid;
        for (const [id, biz, nome] of [[partnerUserId, businessId, 'agenda_parceiro'], [otherUserId, otherBusinessId, 'agenda_outro']]) {
            await prismaClient.businessUser.create({
                data: { uuid: id, business_info_uuid: biz, name: nome, user_name: nome, email: `${nome}@teste.com`, password: 'hash', is_admin: true, status: 'active' },
            });
        }
        await prismaClient.userInfo.create({ data: { uuid: userInfoId, document: '52998224725', full_name: 'Usuario Agenda', date_of_birth: '01/01/1990', created_at: new Date().toISOString() } });
        await prismaClient.userAuth.create({ data: { uuid: authId, document: '52998224725', email: `agenda-${authId}@teste.com`, password: 'x', user_info_uuid: userInfoId, created_at: new Date().toISOString() } });
        await prismaClient.categories.create({ data: { uuid: categoryId, name: 'Categoria Agenda', is_active: true } });
        for (const [id, tipo] of [[servicoId, 'BOOKABLE_SERVICE'], [fisicoId, 'PHYSICAL']] as const) {
            await prismaClient.products.create({
                data: {
                    uuid: id, category_uuid: categoryId, product_type: tipo, name: `Produto ${tipo}`, description: 'd', original_price: 10000,
                    promotional_price: 9000, discount: 100000, stock: 1, business_info_uuid: businessId, is_active: true,
                    created_by_uuid: partnerUserId, updated_by_uuid: partnerUserId,
                },
            });
        }
        userToken = new AppUserJWToken().create({ uuid: { uuid: authId } } as any);
        partnerToken = new CompanyAdminJWToken().create({ uuid: { uuid: partnerUserId }, business_info_uuid: { uuid: businessId } } as any);
        otherToken = new CompanyAdminJWToken().create({ uuid: { uuid: otherUserId }, business_info_uuid: { uuid: otherBusinessId } } as any);
    });

    afterAll(async () => {
        const reqs = await prismaClient.serviceRequest.findMany({ where: { user_info_uuid: userInfoId }, select: { uuid: true } });
        const ids = reqs.map(r => r.uuid);
        await prismaClient.confirmedAppointment.deleteMany({ where: { service_request_uuid: { in: ids } } });
        await prismaClient.suggestedSlot.deleteMany({ where: { service_request_uuid: { in: ids } } });
        await prismaClient.requestedWindow.deleteMany({ where: { service_request_uuid: { in: ids } } });
        await prismaClient.serviceRequest.deleteMany({ where: { uuid: { in: ids } } });
        await prismaClient.products.deleteMany({ where: { uuid: { in: [servicoId, fisicoId] } } });
        await prismaClient.categories.deleteMany({ where: { uuid: categoryId } });
        await prismaClient.userAuth.deleteMany({ where: { uuid: authId } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: userInfoId } });
        await prismaClient.businessUser.deleteMany({ where: { uuid: { in: [partnerUserId, otherUserId] } } });
    });

    it('recusa sem login (401)', async () => {
        expect((await request(app).post('/service-scheduling').send({})).status).toBe(401);
    });

    it('recusa pedido sem janelas (400)', async () => {
        expect((await solicitar({ product_uuid: servicoId, requested_windows: [] })).status).toBe(400);
    });

    it.each([
        ['data no passado', janela(diaDaqui(-3))],
        ['data inválida', janela('abc')],
        ['período inválido', janela(diaDaqui(5), 'MADRUGADA')],
    ])('recusa %s (400) e não cria nada', async (_nome, w) => {
        const res = await solicitar({ product_uuid: servicoId, requested_windows: [w] });
        expect(res.status).toBe(400);
        expect(await prismaClient.serviceRequest.count({ where: { user_info_uuid: userInfoId } })).toBe(0);
    });

    it('recusa pedido para produto que não é serviço agendável (400)', async () => {
        expect((await solicitar({ product_uuid: fisicoId, requested_windows: [janela(diaDaqui(5))] })).status).toBe(400);
    });

    it('aceita hoje e datas futuras, e a data volta igual na listagem do usuário', async () => {
        const res = await solicitar({ product_uuid: servicoId, requested_windows: [janela(diaDaqui(0), 'AFTERNOON'), janela(diaDaqui(7))] });
        expect([200, 201]).toContain(res.status);
        requestId = res.body.request_uuid;
        expect(res.body.status).toBe('PENDING_PROVIDER_OPTIONS');
        const lista = await request(app).get('/service-scheduling/my-requests').set('Authorization', `Bearer ${userToken}`);
        expect(lista.status).toBe(200);
        expect(JSON.stringify(lista.body)).toContain(diaDaqui(7));
    });

    it('o parceiro dono vê o pedido pendente; outro parceiro não', async () => {
        const dono = await request(app).get('/service-scheduling/provider/pending').set('Authorization', `Bearer ${partnerToken}`);
        expect(JSON.stringify(dono.body)).toContain(requestId);
        const outro = await request(app).get('/service-scheduling/provider/pending').set('Authorization', `Bearer ${otherToken}`);
        expect(JSON.stringify(outro.body)).not.toContain(requestId);
    });

    it('parceiro recusa horário no passado (400) e horário inválido (400)', async () => {
        const passado = new Date(Date.now() - 86400000).toISOString();
        const r1 = await request(app).patch(`/service-scheduling/${requestId}/suggest-slots`).set('Authorization', `Bearer ${partnerToken}`).send({ suggested_slots: [{ start_datetime: passado }] });
        expect(r1.status).toBe(400);
        const r2 = await request(app).patch(`/service-scheduling/${requestId}/suggest-slots`).set('Authorization', `Bearer ${partnerToken}`).send({ suggested_slots: [{ start_datetime: 'xyz' }] });
        expect(r2.status).toBe(400);
    });

    it('outro parceiro não pode oferecer horários neste pedido (403)', async () => {
        const futuro = new Date(Date.now() + 5 * 86400000).toISOString();
        const res = await request(app).patch(`/service-scheduling/${requestId}/suggest-slots`).set('Authorization', `Bearer ${otherToken}`).send({ suggested_slots: [{ start_datetime: futuro }] });
        expect(res.status).toBe(403);
    });

    it('parceiro dono oferece horários futuros e o pedido muda de status', async () => {
        const futuro = new Date(Date.now() + 5 * 86400000).toISOString();
        const res = await request(app).patch(`/service-scheduling/${requestId}/suggest-slots`).set('Authorization', `Bearer ${partnerToken}`).send({ suggested_slots: [{ start_datetime: futuro }] });
        expect([200, 204]).toContain(res.status);
        const pedido = await prismaClient.serviceRequest.findUnique({ where: { uuid: requestId } });
        expect(pedido!.status).toBe('PENDING_USER_SELECTION');
    });
    it('usuário confirma um horário e a listagem devolve o dia e a hora confirmados', async () => {
        const antes = await request(app).get('/service-scheduling/my-requests').set('Authorization', `Bearer ${userToken}`);
        const pedido = antes.body.requests.find((r: any) => r.request_uuid === requestId);
        expect(pedido.scheduled_date).toBeNull();
        const slot = pedido.suggested_slots[0];
        const conf = await request(app).patch(`/service-scheduling/${requestId}/confirm`).set('Authorization', `Bearer ${userToken}`).send({ selected_slot_uuid: slot.slot_uuid });
        expect([200, 201]).toContain(conf.status);
        const depois = await request(app).get('/service-scheduling/my-requests').set('Authorization', `Bearer ${userToken}`);
        const confirmado = depois.body.requests.find((r: any) => r.request_uuid === requestId);
        expect(confirmado.status).toBe('CONFIRMED');
        expect(confirmado.scheduled_date).toBe(slot.start_datetime);
    });
});
