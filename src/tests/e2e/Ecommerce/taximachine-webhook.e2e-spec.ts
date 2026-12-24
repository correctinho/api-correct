import request from 'supertest';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { app } from '../../../app';
import { createTestBusinessInfo } from '../helpers/test-factories';

/**
 * Webhook da Machine (TaxiMachine): POST /webhooks/taximachine?token=...
 * Formato atual: request_id, status_code, event_id, datetime. O formato antigo (id/status) segue aceito.
 */
describe('E2E - Webhook da Machine (entregas)', () => {
    const SECRET = 'segredo-de-teste-machine';
    const userInfoId = uuidV4();
    const orderA = uuidV4();
    const orderB = uuidV4();
    const requestA = '910001';
    const requestB = '910002';
    let businessId: string;

    const enviar = (body: Record<string, any>, token = SECRET) =>
        request(app).post(`/webhooks/taximachine?token=${token}`).send(body);
    const evento = (request_id: string, status_code: string, datetime: string, event_id = uuidV4()) =>
        ({ datetime, event_id, request_id: Number(request_id), status_code, status_label: 'X' });
    const entrega = (order: string) => prismaClient.delivery.findUnique({ where: { ecommerce_order_uuid: order } });
    const pedido = (order: string) => prismaClient.ecommerceOrder.findUnique({ where: { uuid: order } });

    beforeAll(async () => {
        process.env.TAXIMACHINE_WEBHOOK_SECRET = SECRET;
        const business = await createTestBusinessInfo({ status: 'active' });
        businessId = business.uuid;
        await prismaClient.userInfo.create({ data: { uuid: userInfoId, document: '52998224725', full_name: 'Cliente Entrega', date_of_birth: '01/01/2000' } });
        for (const [order, ext] of [[orderA, requestA], [orderB, requestB]]) {
            await prismaClient.ecommerceOrder.create({
                data: { uuid: order, user_info_uuid: userInfoId, business_info_uuid: businessId, status: 'PAID', total_items_amount: 4500, freight_amount: 800 },
            });
            await prismaClient.delivery.create({ data: { ecommerce_order_uuid: order, external_delivery_id: ext, provider: 'TAXIMACHINE', status: 'PENDING' } });
        }
    });

    afterAll(async () => {
        await prismaClient.deliveryWebhookEvent.deleteMany({ where: { request_id: { in: [requestA, requestB, '999999'] } } });
        await prismaClient.delivery.deleteMany({ where: { ecommerce_order_uuid: { in: [orderA, orderB] } } });
        await prismaClient.ecommerceOrder.deleteMany({ where: { uuid: { in: [orderA, orderB] } } });
        await prismaClient.userInfo.deleteMany({ where: { uuid: userInfoId } });
    });

    it('recusa chamada sem o token secreto correto', async () => {
        const res = await enviar(evento(requestA, 'E', '2026-12-24T10:00:00Z'), 'token-errado');
        expect(res.status).toBe(401);
        expect((await entrega(orderA))!.status).toBe('PENDING');
    });

    it('aceito: entrega aceita pelo entregador', async () => {
        const res = await enviar(evento(requestA, 'A', '2026-12-24T10:00:00Z'));
        expect(res.status).toBe(200);
        expect((await entrega(orderA))!.status).toBe('ACCEPTED');
    });

    it('em andamento: entrega IN_PROGRESS e pedido IN_TRANSIT', async () => {
        const res = await enviar(evento(requestA, 'E', '2026-12-24T10:10:00Z'));
        expect(res.status).toBe(200);
        expect((await entrega(orderA))!.status).toBe('IN_PROGRESS');
        expect((await pedido(orderA))!.status).toBe('IN_TRANSIT');
    });

    it('evento repetido (mesmo event_id) é ignorado e registrado uma única vez', async () => {
        const repetido = evento(requestA, 'G', '2026-12-24T10:20:00Z', uuidV4());
        await enviar(repetido);
        const antes = await prismaClient.deliveryWebhookEvent.count({ where: { event_id: repetido.event_id } });
        const res = await enviar(repetido);
        expect(res.status).toBe(200);
        expect(antes).toBe(1);
        expect(await prismaClient.deliveryWebhookEvent.count({ where: { event_id: repetido.event_id } })).toBe(1);
    });

    it('evento mais antigo que o último aplicado não volta o status', async () => {
        // o último aplicado (G às 10:20) é de depois do "distribuindo" das 10:05
        await enviar(evento(requestA, 'E', '2026-12-24T10:30:00Z'));
        const res = await enviar(evento(requestA, 'D', '2026-12-24T10:05:00Z'));
        expect(res.status).toBe(200);
        expect((await entrega(orderA))!.status).toBe('IN_PROGRESS');
    });

    it('aviso de chegada ao local (AP) e parada entregue (ER) ficam registrados sem mudar o status', async () => {
        const ap = evento(requestA, 'AP', '2026-12-24T10:40:00Z');
        await enviar(ap);
        await enviar({ ...evento(requestA, 'ER', '2026-12-24T10:41:00Z'), stop_id: 567 });
        expect((await entrega(orderA))!.status).toBe('IN_PROGRESS');
        expect(await prismaClient.deliveryWebhookEvent.count({ where: { request_id: requestA, status_code: { in: ['AP', 'ER'] } } })).toBe(2);
    });

    it('finalizada: entrega FINISHED e pedido DELIVERED; um cancelamento tardio não desfaz', async () => {
        await enviar(evento(requestA, 'F', '2026-12-24T11:00:00Z'));
        expect((await entrega(orderA))!.status).toBe('FINISHED');
        expect((await pedido(orderA))!.status).toBe('DELIVERED');

        await enviar(evento(requestA, 'C', '2026-12-24T11:05:00Z'));
        expect((await entrega(orderA))!.status).toBe('FINISHED');
        expect((await pedido(orderA))!.status).toBe('DELIVERED');
    });

    it('formato antigo (id/status) ainda funciona: cancelada cancela o pedido', async () => {
        const res = await enviar({ id: requestB, status: 'C' });
        expect(res.status).toBe(200);
        expect((await entrega(orderB))!.status).toBe('CANCELLED');
        expect((await pedido(orderB))!.status).toBe('CANCELED');
    });

    it('entrega desconhecida e corpo sem identificador respondem 200 sem erro', async () => {
        expect((await enviar(evento('999999', 'E', '2026-12-24T12:00:00Z'))).status).toBe(200);
        expect((await enviar({ qualquer: 'coisa' })).status).toBe(200);
    });
});
