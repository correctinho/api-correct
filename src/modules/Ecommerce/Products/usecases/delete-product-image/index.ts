import { StorageSelector } from "../../../../../infra/providers/storage/storage-selector";
import { CompanyUserPrismaRepository } from "../../../../Company/CompanyUser/repositories/implementations/company-user.prisma.repository";
import { ProductPrismaRepository } from "../../repositories/implementations/product-prisma.repository";
import { DeleteProductImageController } from "./delete-product-image.controller";

const productRepository = new ProductPrismaRepository();
const businessUserRepository = new CompanyUserPrismaRepository();
const supabaseStorage = new StorageSelector()
const deleteProductImagesController = new DeleteProductImageController(
    productRepository,
    businessUserRepository,
    supabaseStorage
);

export { deleteProductImagesController };