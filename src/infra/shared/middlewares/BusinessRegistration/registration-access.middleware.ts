import { Request, Response, NextFunction } from 'express'
import { BusinessRegistrationJWToken } from '../../crypto/token/BusinessRegistration/jwt.token'
import { CompanyAdminJWToken } from '../../crypto/token/CompanyAdmin/jwt.token'
import { CompanyUserPrismaRepository } from '../../../../modules/Company/CompanyUser/repositories/implementations/company-user.prisma.repository'
import { EnsureValidCompanyUserUsecase } from '../CompanyAdmin/ensure-valid-company-admin.usecase.middlware'

/**
 * Libera as rotas /business/:uuid/* apenas para o dono do cadastro:
 * com o token de cadastro ou com o login de um usuário da própria empresa.
 */
export const registrationAccess = async (req: Request, res: Response, next: NextFunction) => {
    const [, token] = (req.headers.authorization || '').split(' ')
    if (!token) return res.status(401).json({ error: 'Token is missing' })

    try {
        let businessInfoUuid = new BusinessRegistrationJWToken().validate(token)?.sub

        if (!businessInfoUuid) {
            const companyUser = new CompanyAdminJWToken().validate(token)
            if (!companyUser?.sub) {
                return res.status(401).json({ error: 'Acesso expirado ou inválido' })
            }
            const usecase = new EnsureValidCompanyUserUsecase(new CompanyUserPrismaRepository())
            businessInfoUuid = (await usecase.execute(companyUser.sub)).businessInfoUuid
        }

        if (businessInfoUuid !== req.params.uuid) {
            return res.status(403).json({ error: 'Acesso negado a este cadastro' })
        }

        return next()
    } catch (err: any) {
        return res.status(err.statusCode || 500).json({ error: err.message })
    }
}
