import { Uuid } from "../../../../../@shared/ValueObjects/uuid.vo";
import { prismaClient } from "../../../../../infra/databases/prisma.config";
import { BenefitGroupsEntity } from "../../../BenefitGroups/entities/benefit-groups.entity";
import { BusinessItemsDetailsEntity } from "../../entities/businessItemDetails.entity";
import { OutputFindEmployerItemDetailsDTO } from "../../usecases/CorrectAdmin/findItemDetailsByCorrect/dto/find-employer-item.dto";
import { IBusinessItemDetailsRepository } from "../business-item-details.repository";
import { randomUUID } from 'crypto'
import { newDateF } from "../../../../../utils/date";

export class BusinessItemDetailsPrismaRepository implements IBusinessItemDetailsRepository {
  async findItemUuidByUuid(uuid: string): Promise<string | null> {
    const result = await prismaClient.employerItemDetails.findUnique({
      where: {
        uuid: uuid
      },
      select: {
        item_uuid: true
      }
    });

    if (!result) return null;

    return result.item_uuid;
  }

  async findByIdWithItems(id: Uuid): Promise<OutputFindEmployerItemDetailsDTO | null> {
    const result = await prismaClient.employerItemDetails.findUnique({
      where: {
        uuid: id.uuid
      },
      select: {
        uuid: true,
        item_uuid: true,
        business_info_uuid: true,
        cycle_start_day: true,
        cycle_end_day: true,
        created_at: true,
        updated_at: true,
        Item: {
          select: {
            uuid: true,
            name: true,
            item_type: true,
            item_category: true,
            parent_uuid: true,
            business_info_uuid: true
          }
        }
      }
    })
    if (!result) return null

    return result as OutputFindEmployerItemDetailsDTO
  }

  async findByItemUuidAndBusinessInfo(businessInfoId: string, itemId: string): Promise<OutputFindEmployerItemDetailsDTO | null> {
    const result = await prismaClient.employerItemDetails.findFirst({
      where: {
        business_info_uuid: businessInfoId,
        item_uuid: itemId
      },
      select: {
        uuid: true,
        item_uuid: true,
        business_info_uuid: true,
        cycle_start_day: true,
        cycle_end_day: true,
        created_at: true,
        updated_at: true,
        Item: {
          select: {
            uuid: true,
            name: true,
            item_type: true,
            item_category: true,
            parent_uuid: true,
            business_info_uuid: true
          }
        },
        BenefitGroups: {
          select: {
            uuid: true,
            group_name: true,
            is_default: true,
            employer_item_details_uuid: true,
            value: true,
            business_info_uuid: true,
            created_at: true
          }
        }
      }
    })
    if (!result) return null

    return result as OutputFindEmployerItemDetailsDTO
  }
  async createOrUpdateItemAndGroup(itemEntity: BusinessItemsDetailsEntity, groupEntity: BenefitGroupsEntity) {
    const dataItemEntity = itemEntity.toJSON()
    const benefitGroupEntity = groupEntity.toJSON()
    const [employerItem, group] = await prismaClient.$transaction([
      prismaClient.employerItemDetails.upsert({
        where: {
          uuid: dataItemEntity.uuid
        },
        create: {
          uuid: dataItemEntity.uuid,
          item_uuid: dataItemEntity.item_uuid,
          business_info_uuid: dataItemEntity.business_info_uuid,
          cycle_end_day: dataItemEntity.cycle_end_day,
          cycle_start_day: dataItemEntity.cycle_start_day,
          is_active: dataItemEntity.is_active,
          created_at: dataItemEntity.created_at
        },
        update: {
          cycle_end_day: dataItemEntity.cycle_end_day,
          cycle_start_day: dataItemEntity.cycle_start_day,
          is_active: dataItemEntity.is_active,
          updated_at: dataItemEntity.updated_at
        }
      }),
      prismaClient.benefitGroups.upsert({
        where: {
          uuid: benefitGroupEntity.uuid
        },
        create: {
          uuid: benefitGroupEntity.uuid,
          group_name: benefitGroupEntity.group_name,
          employer_item_details_uuid: benefitGroupEntity.employer_item_details_uuid,
          value: benefitGroupEntity.value,
          business_info_uuid: benefitGroupEntity.business_info_uuid,
          is_default: benefitGroupEntity.is_default,
          created_at: benefitGroupEntity.created_at
        },
        update: {
          group_name: benefitGroupEntity.group_name,
          value: benefitGroupEntity.value,
          business_info_uuid: benefitGroupEntity.business_info_uuid,
          is_default: benefitGroupEntity.is_default,
          updated_at: benefitGroupEntity.updated_at
        }
      })

    ])

    try {
      const item = await prismaClient.item.findUnique({
        where: { uuid: dataItemEntity.item_uuid },
        select: { name: true, item_category: true }
      });

      const employees = await prismaClient.employee.findMany({
        where: {
          business_info_uuid: dataItemEntity.business_info_uuid,
          status: 'active'
        },
        select: { user_info_uuid: true }
      });

      if (employees.length > 0) {
        const now = newDateF(new Date());
        await prismaClient.userItem.createMany({
          data: employees.map((emp) => ({
            uuid: randomUUID(),
            user_info_uuid: emp.user_info_uuid,
            business_info_uuid: dataItemEntity.business_info_uuid,
            item_uuid: dataItemEntity.item_uuid,
            item_name: item?.name || benefitGroupEntity.group_name || 'Benefício',
            // Pós-pago nasce zerado: o limite só entra na ativação, com extrato.
            balance: item?.item_category === 'pos_pago' ? 0 : benefitGroupEntity.value,
            group_uuid: benefitGroupEntity.uuid,
            status: 'inactive',
            created_at: now
          })),
          skipDuplicates: true
        });
      }
    } catch (provisionError) {
      console.error("Erro ao provisionar userItems para colaboradores existentes:", provisionError);
    }

    return {
      employerItem: {
        uuid: employerItem.uuid,
        item_uuid: employerItem.item_uuid,
        business_info_uuid: employerItem.business_info_uuid,
        cycle_end_day: employerItem.cycle_end_day,
        cycle_start_day: employerItem.cycle_start_day,
        is_active: employerItem.is_active,
        created_at: employerItem.created_at,
        updated_at: employerItem.updated_at
      },
      defaultGroup: {
        uuid: group.uuid,
        group_name: group.group_name,
        employer_item_details_uuid: group.employer_item_details_uuid,
        value: group.value,
        business_info_uuid: group.business_info_uuid,
        is_default: group.is_default,
        created_at: group.created_at,
        updated_at: group.updated_at

      }

    }
  }

  async create(entity: BusinessItemsDetailsEntity): Promise<void> {
    await prismaClient.employerItemDetails.create({
      data: {
        uuid: entity.uuid.uuid,
        item_uuid: entity.item_uuid.uuid,
        business_info_uuid: entity.business_info_uuid.uuid,
        cycle_end_day: entity.cycle_end_day,
        cycle_start_day: entity.cycle_start_day,
        is_active: entity.is_active,
        created_at: entity.created_at
      }
    })
  }
  async update(entity: BusinessItemsDetailsEntity): Promise<void> {
    await prismaClient.employerItemDetails.update({
      where: {
        uuid: entity.uuid.uuid
      },
      data: {
        cycle_start_day: entity.cycle_start_day,
        cycle_end_day: entity.cycle_end_day,
        updated_at: entity.updated_at
      }
    })
  }
  async find(id: Uuid): Promise<BusinessItemsDetailsEntity | null> {
    const result = await prismaClient.employerItemDetails.findUnique({
      where: {
        uuid: id.uuid
      }
    })
    if (!result) return null
    return {
      uuid: new Uuid(result.uuid),
      item_uuid: new Uuid(result.item_uuid),
      business_info_uuid: new Uuid(result.business_info_uuid),
      cycle_start_day: result.cycle_start_day,
      cycle_end_day: result.cycle_end_day,
      is_active: result.is_active,
      created_at: result.created_at,
      updated_at: result.updated_at
    } as BusinessItemsDetailsEntity
  }
  async findAll(): Promise<BusinessItemsDetailsEntity[]> {
    const result = await prismaClient.employerItemDetails.findMany()

    return result as BusinessItemsDetailsEntity[] | []
  }

  async findAllEmployerItems(businessInfoId: string): Promise<OutputFindEmployerItemDetailsDTO[]> {
    const result = await prismaClient.employerItemDetails.findMany({
      where: { business_info_uuid: businessInfoId },
      select: {
        uuid: true,
        item_uuid: true,
        business_info_uuid: true,
        cycle_start_day: true,
        cycle_end_day: true,
        is_active: true,
        created_at: true,
        updated_at: true,
        Item: true,
        BenefitGroups: true
      }
    })
    return result as OutputFindEmployerItemDetailsDTO[] | []

  }

  async getMetrics(businessInfoUuid: string, itemUuid: string): Promise<{ total_lives: number; estimated_cost: number }> {
    // Busca todos os itens de usuário ATIVOS para este benefício
    const activeUserItems = await prismaClient.userItem.findMany({
      where: {
        business_info_uuid: businessInfoUuid,
        item_uuid: itemUuid,
        status: 'active' // Só contamos quem está ativo
      },
      include: {
        BenefitGroups: true // Precisamos do grupo para saber o valor
      }
    });

    const total_lives = activeUserItems.length;

    // Soma os valores dos grupos (se o grupo for nulo, soma 0)
    // O valor no banco está em CENTAVOS, mantemos em centavos aqui
    const estimated_cost = activeUserItems.reduce((acc, curr) => {
      return acc + (curr.BenefitGroups?.value || 0);
    }, 0);

    return {
      total_lives,
      estimated_cost
    };
  }

  
}
