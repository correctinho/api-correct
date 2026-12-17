import { Prisma } from "@prisma/client"
import { CustomError } from "../../../../errors/custom.error"
import { prismaClient } from "../../../../infra/databases/prisma.config"
import { CorrectUserChanges, CorrectUserRow, ICorrectUserManagementRepository } from "../correct-user-management.repository"

// A senha nunca sai do banco
const select = { uuid: true, name: true, userName: true, email: true, isAdmin: true, is_active: true }

type Selected = Prisma.CorrectAdminGetPayload<{ select: typeof select }>

const toRow = ({ is_active, ...user }: Selected): CorrectUserRow => ({ ...user, isActive: is_active })

export class CorrectUserManagementPrismaRepository implements ICorrectUserManagementRepository {
    async list(page: number, limit: number) {
        const [users, total] = await Promise.all([
            prismaClient.correctAdmin.findMany({
                select,
                skip: (page - 1) * limit,
                take: limit,
                orderBy: [{ name: "asc" }, { uuid: "asc" }]
            }),
            prismaClient.correctAdmin.count()
        ])

        return { users: users.map(toRow), total }
    }

    async findById(uuid: string) {
        const user = await prismaClient.correctAdmin.findUnique({ where: { uuid }, select })

        return user ? toRow(user) : null
    }

    async emailInUse(email: string, exceptUuid: string) {
        const found = await prismaClient.correctAdmin.findFirst({
            where: { email: { equals: email, mode: "insensitive" }, uuid: { not: exceptUuid } },
            select: { uuid: true }
        })

        return !!found
    }

    async update(uuid: string, changes: CorrectUserChanges) {
        // Serializable: duas alterações simultâneas não conseguem remover os dois últimos administradores
        return prismaClient.$transaction(async (tx) => {
            const user = await tx.correctAdmin.update({
                where: { uuid },
                data: {
                    name: changes.name,
                    email: changes.email,
                    isAdmin: changes.isAdmin,
                    is_active: changes.isActive,
                    password: changes.passwordHash
                },
                select
            })

            const activeAdmins = await tx.correctAdmin.count({ where: { isAdmin: true, is_active: true } })
            if (activeAdmins === 0) throw new CustomError("Deve existir pelo menos um administrador ativo", 409)

            return toRow(user)
        }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })
    }
}
