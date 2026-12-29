import { BusinessOrderPrismaRepository } from '../../../repositories/implementations/business-order-prisma.repository';
import { ListAllRechargeOrdersController } from './list-all-recharge-orders.controller';
import { StorageSelector } from '../../../../../../infra/providers/storage/storage-selector';

const businessOrderRepository = new BusinessOrderPrismaRepository();
const storageProvider = new StorageSelector();

export const listAllRechargeOrdersController = new ListAllRechargeOrdersController(
    businessOrderRepository,
    storageProvider
);
