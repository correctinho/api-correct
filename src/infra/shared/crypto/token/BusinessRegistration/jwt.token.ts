import { createHmac } from 'crypto'
import { sign, verify } from 'jsonwebtoken'
import { CustomError } from '../../../../../errors/custom.error'

export type TokenBusinessRegistration = {
    sub: string
}

/**
 * Token do parceiro que ainda não tem login: prova que a pessoa acabou de
 * fazer o cadastro ou abriu o link enviado ao e-mail cadastrado.
 * O `sub` é o uuid da empresa.
 */
export class BusinessRegistrationJWToken {
    // Lido a cada uso: sem segredo, nada é assinado nem aceito.
    private secret(): string | null {
        const secret = process.env.SECRET_KEY_TOKEN_BUSINESS_REGISTRATION
        if (!secret) return null
        return createHmac('sha256', secret).digest('base64')
    }

    create(businessInfoUuid: string): string {
        const secret = this.secret()
        if (!secret) throw new CustomError('SECRET_KEY_TOKEN_BUSINESS_REGISTRATION não configurada', 500)

        return sign({}, secret, { subject: businessInfoUuid, expiresIn: '24h' })
    }

    validate(token: string): TokenBusinessRegistration | null {
        const secret = this.secret()
        if (!secret) return null

        try {
            return verify(token, secret) as TokenBusinessRegistration
        } catch (err) {
            return null
        }
    }
}
