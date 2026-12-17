import { AppUserInfoPrismaRepository } from "../../../AppUserManagement/repositories/implementations-user-info/app-user-info-prisma.repository";
import { ListAppUsersByAdminController } from "./list-app-users-by-admin.controller";
import { ListAppUsersByAdminUsecase } from "./list-app-users-by-admin.usecase";

const listAppUsersByAdminUsecase = new ListAppUsersByAdminUsecase(new AppUserInfoPrismaRepository());
const listAppUsersByAdminController = new ListAppUsersByAdminController(listAppUsersByAdminUsecase);

export { listAppUsersByAdminController };
