import { PasswordBcrypt } from "../../../../crypto/password.bcrypt"
import { CustomError } from "../../../../errors/custom.error"
import { assertEmail, assertName, assertPassword } from "../../correct-user.rules"
import { CorrectUserChanges, ICorrectUserManagementRepository } from "../../repositories/correct-user-management.repository"

export const CORRECT_USERS_PAGE_SIZE = 15

export class ManageCorrectUsersUsecase {
    constructor(private readonly repository: ICorrectUserManagementRepository) { }

    async list(requestedPage: number) {
        const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1
        const { users, total } = await this.repository.list(page, CORRECT_USERS_PAGE_SIZE)

        return {
            data: users,
            meta: {
                total_records: total,
                current_page: page,
                limit: CORRECT_USERS_PAGE_SIZE,
                total_pages: Math.max(1, Math.ceil(total / CORRECT_USERS_PAGE_SIZE))
            }
        }
    }

    async updateProfile(actorUuid: string, uuid: string, input: { name?: unknown; email?: unknown; isAdmin?: unknown }) {
        await this.ensureExists(uuid)

        const changes: CorrectUserChanges = {
            name: assertName(input.name),
            email: assertEmail(input.email)
        }
        if (typeof input.isAdmin !== "boolean") throw new CustomError("Perfil inválido", 400)
        if (actorUuid === uuid && !input.isAdmin) throw new CustomError("Você não pode retirar o seu próprio perfil de administrador", 400)
        changes.isAdmin = input.isAdmin

        if (await this.repository.emailInUse(changes.email, uuid)) throw new CustomError("E-mail já cadastrado", 409)

        return this.repository.update(uuid, changes)
    }

    async resetPassword(uuid: string, password: unknown) {
        await this.ensureExists(uuid)
        const passwordHash = await new PasswordBcrypt().hash(assertPassword(password))

        await this.repository.update(uuid, { passwordHash })
    }

    async setActive(actorUuid: string, uuid: string, isActive: unknown) {
        if (typeof isActive !== "boolean") throw new CustomError("Situação inválida", 400)
        await this.ensureExists(uuid)
        if (actorUuid === uuid && !isActive) throw new CustomError("Você não pode desativar o seu próprio acesso", 400)

        return this.repository.update(uuid, { isActive })
    }

    private async ensureExists(uuid: string) {
        if (!(await this.repository.findById(uuid))) throw new CustomError("Usuário não encontrado", 404)
    }
}
