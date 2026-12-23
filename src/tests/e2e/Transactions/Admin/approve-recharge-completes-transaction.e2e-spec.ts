import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { BusinessOrderPrismaRepository } from '../../../../modules/Company/BusinessItemsDetails/repositories/implementations/business-order-prisma.repository';

// Ao aprovar uma recarga, a transação financeira ligada ao pedido deve ficar concluída,
// para a Central de Transações não mostrar "Pendente" enquanto Recargas mostra "Aprovado".
describe('E2E - Aprovar recarga conclui a transação', () => {
    const businessId = uuidV4();
    const itemId = uuidV4();
    const orderId = uuidV4();
    const transactionId = uuidV4();
    const providerTxId = `recarga-${uuidV4()}`;
    const repo = new BusinessOrderPrismaRepository();

    beforeAll(async () => {
        const address = await prismaClient.address.create({ data: { uuid: uuidV4(), postal_code: '00000000' } });
        await prismaClient.businessInfo.create({
            data: {
                uuid: businessId,
                document: `${Math.floor(Math.random() * 99999999999999).toString().padStart(14, '0')}`,
                classification: 'A',
                colaborators_number: 1,
                status: 'active',
                phone_1: '11999999999',
                email: `rec-${businessId}@business.com`,
                business_type: 'empregador',
                Address: { connect: { uuid: address.uuid } },
                fantasy_name: 'Empresa Recarga',
                created_at: new Date().toISOString(),
            },
        });
        await prismaClient.item.create({
            data: { uuid: itemId, name: 'Item Recarga', item_category: 'pre_pago', description: 'd', item_type: 'produto', created_at: new Date().toISOString() },
        });
        await prismaClient.businessOrder.create({
            data: { uuid: orderId, business_info_uuid: businessId, item_uuid: itemId, total_amount: 5000, status: 'PENDING', provider_tx_id: providerTxId },
        });
        await prismaClient.transactions.create({
            data: {
                uuid: transactionId,
                status: 'pending',
                transaction_type: 'COMPANY_PRE_PAID_RECHARGE',
                provider_tx_id: providerTxId,
                original_price: 5000,
                net_price: 5000,
                partner_credit_amount: 0,
                BusinessInfo: { connect: { uuid: businessId } },
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            } as any,
        });
    });

    afterAll(async () => {
        await prismaClient.transactions.deleteMany({ where: { uuid: transactionId } });
        await prismaClient.businessOrder.deleteMany({ where: { uuid: orderId } });
        await prismaClient.item.deleteMany({ where: { uuid: itemId } });
        await prismaClient.businessInfo.deleteMany({ where: { uuid: businessId } });
        await prismaClient.address.deleteMany({ where: { postal_code: '00000000' } });
    });

    it('marca o pedido como pago e a transação como concluída', async () => {
        await repo.approveOrderTransaction(orderId);

        const order = await prismaClient.businessOrder.findUnique({ where: { uuid: orderId } });
        const tx = await prismaClient.transactions.findUnique({ where: { uuid: transactionId } });
        expect(order!.status).toBe('PAID');
        expect(tx!.status).toBe('success');
        expect(tx!.paid_at).toBeTruthy();
    });
});
