import { BusinessOrderPrismaRepository } from "../../../repositories/implementations/business-order-prisma.repository";
import { ListBusinessOrdersByCorrectAdminController } from "./list-business-orders-by-correct-admin.controller";
import { StorageSelector } from "../../../../../../infra/providers/storage/storage-selector";

const businessOrderRepository = new BusinessOrderPrismaRepository();
const storage = new StorageSelector();

const listBusinessOrdersByCorrectAdminController = new ListBusinessOrdersByCorrectAdminController(
    businessOrderRepository,
    storage
);

export { listBusinessOrdersByCorrectAdminController };