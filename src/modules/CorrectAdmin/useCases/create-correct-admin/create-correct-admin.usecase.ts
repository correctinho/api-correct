import { CustomError } from "../../../../errors/custom.error"
import { assertEmail, assertName, assertPassword } from "../../correct-user.rules"
import { InputCreateAdminDTO } from "../../correct-dto/correct.dto"
import { CorrectAdminEntity } from "../../entities/correct-admin.entity"
import { ICorrectAdminRepository } from "../../repositories/correct-admin.repository"


export class CreateCorrectAdminUseCase {
    constructor(
        private adminRepository: ICorrectAdminRepository
    ) { }

    async execute(data: InputCreateAdminDTO) {
        data = {
            ...data,
            name: assertName(data.name),
            email: assertEmail(data.email),
            password: assertPassword(data.password)
        }
        if (typeof data.userName !== "string" || !/^[^\s]{3,}$/.test(data.userName)) {
            throw new CustomError("Usuário deve ter pelo menos 3 caracteres, sem espaços", 400)
        }

        const admin = await CorrectAdminEntity.create(data)

        const adminExists = await this.adminRepository.findByUserName(data.userName)

        if (adminExists) throw new CustomError("Nome de usuário já cadastrado", 409)

        if (await this.adminRepository.findByEmail(admin.email)) throw new CustomError("E-mail já cadastrado", 409)

        if (!admin.isAdmin) {
            await this.adminRepository.createCorrectUser(admin)
        } else {
            await this.adminRepository.create(admin)
        }


        return {
            uuid: admin.uuid,
            name: admin.name,
            email: admin.email,
            userName: admin.userName,
            isAdmin: admin.isAdmin
        }
    }
}