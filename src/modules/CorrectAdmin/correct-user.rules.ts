import { CustomError } from "../../errors/custom.error"

export const MIN_PASSWORD_LENGTH = 8

export function assertName(name: unknown): string {
    if (typeof name !== "string" || name.trim().length < 3) throw new CustomError("Nome deve ter pelo menos 3 letras", 400)
    return name.trim()
}

export function assertEmail(email: unknown): string {
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new CustomError("E-mail inválido", 400)
    return email.trim().toLowerCase()
}

export function assertPassword(password: unknown): string {
    if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
        throw new CustomError(`A senha deve ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres`, 400)
    }
    return password
}
