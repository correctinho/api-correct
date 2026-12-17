export type CorrectUserRow = {
    uuid: string
    name: string
    userName: string
    email: string
    isAdmin: boolean
    isActive: boolean
}

export type CorrectUserChanges = {
    name?: string
    email?: string
    isAdmin?: boolean
    isActive?: boolean
    passwordHash?: string
}

export interface ICorrectUserManagementRepository {
    list(page: number, limit: number): Promise<{ users: CorrectUserRow[]; total: number }>
    findById(uuid: string): Promise<CorrectUserRow | null>
    emailInUse(email: string, exceptUuid: string): Promise<boolean>
    /** Recusa a alteração que deixaria a plataforma sem administrador ativo */
    update(uuid: string, changes: CorrectUserChanges): Promise<CorrectUserRow>
}
