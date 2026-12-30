import { BusinessOrderPrismaRepository } from "../../../repositories/implementations/business-order-prisma.repository";
import { StorageSelector } from "../../../../../../infra/providers/storage/storage-selector";
import { AxiosSlackProvider } from "../../../../../../infra/providers/SlackProvider";
import { UploadRechargeReceiptController } from "./upload-recharge-receipt.controller";

const businessOrderRepository = new BusinessOrderPrismaRepository();
const storageProvider = new StorageSelector();
const slackProvider = new AxiosSlackProvider();

const uploadRechargeReceiptController = new UploadRechargeReceiptController(
    businessOrderRepository,
    storageProvider,
    slackProvider
);

export { uploadRechargeReceiptController };
