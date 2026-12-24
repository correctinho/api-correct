import { prismaClient } from '../../../../../../infra/databases/prisma.config';
import { IApproveBusinessRepository } from '../../../../domain/repositories/approve-business.repository.interface';
import { ApproveBusinessRepoInputDto, ApproveBusinessOutputDto } from '../../../../application/usecases/dto/approve-business.dto';
import { BusinessStatus } from '@prisma/client';
import { CustomError } from '../../../../../../errors/custom.error';

export class ApproveBusinessPrismaRepository implements IApproveBusinessRepository {
  async approve(data: ApproveBusinessRepoInputDto): Promise<ApproveBusinessOutputDto> {
    return prismaClient.$transaction(async (tx) => {
      const business = await tx.businessInfo.findUnique({
        where: { uuid: data.uuid }
      });

      if (!business) {
        throw new Error('Empresa não encontrada.');
      }

      if (business.status !== 'pending_approval') {
        throw new Error('A empresa não está com status pendente de aprovação.');
      }

      // Empregador com benefício pós-pago sem dia de fechamento de ciclo não consegue
      // gerar faturas: exige a configuração antes de aprovar.
      const isEmployer = business.business_type === 'empregador' || business.business_type === 'empregador_comercio';

      // Aprovar empregador é restrito a administradores (operadores só aprovam parceiros).
      if (isEmployer && data.approver_is_admin !== true) {
        throw new CustomError('Somente administradores podem aprovar empregadores.', 403);
      }

      if (isEmployer) {
        const pendentes = await tx.employerItemDetails.count({
          where: {
            business_info_uuid: data.uuid,
            cycle_end_day: null,
            Item: { item_category: 'pos_pago' },
          },
        });
        if (pendentes > 0) {
          throw new Error('Defina o dia de fechamento do ciclo dos benefícios pós-pagos antes de aprovar o empregador.');
        }
      }

      await tx.businessInfo.update({
        where: { uuid: data.uuid },
        data: {
          status: BusinessStatus.active,
          approved_at: new Date().toISOString(),
        }
      });

      await tx.businessUser.create({
        data: {
          business_info_uuid: data.uuid,
          email: data.admin_email,
          name: business.fantasy_name,
          password: data.password_hash,
          is_admin: true,
          status: 'pending_password',
        }
      });

      return {
        success: true,
        message: 'Empresa aprovada e usuário administrador criado com sucesso.',
        business_type: business.business_type,
      };
    });
  }
}
