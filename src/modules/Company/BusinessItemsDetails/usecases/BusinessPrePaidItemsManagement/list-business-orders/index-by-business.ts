import { BusinessOrderPrismaRepository } from "../../../repositories/implementations/business-order-prisma.repository";
import { ListBusinessOrdersByBusinessController } from "./list-business-orders-by-business.controller";
import { StorageSelector } from "../../../../../../infra/providers/storage/storage-selector";

const businessOrderRepository = new BusinessOrderPrismaRepository();
const storageProvider = new StorageSelector();

const listBusinessOrdersByBusinessController = new ListBusinessOrdersByBusinessController(
    businessOrderRepository,
    storageProvider
);

export { listBusinessOrdersByBusinessController };
