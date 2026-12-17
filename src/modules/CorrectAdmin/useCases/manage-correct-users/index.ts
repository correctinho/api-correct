import { CorrectUserManagementPrismaRepository } from "../../repositories/implementations/correct-user-management.prisma.repository"
import { ManageCorrectUsersController } from "./manage-correct-users.controller"
import { ManageCorrectUsersUsecase } from "./manage-correct-users.usecase"

const manageCorrectUsersController = new ManageCorrectUsersController(
    new ManageCorrectUsersUsecase(new CorrectUserManagementPrismaRepository())
)

export { manageCorrectUsersController }
