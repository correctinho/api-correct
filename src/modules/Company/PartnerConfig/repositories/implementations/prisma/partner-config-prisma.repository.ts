import { includes, random } from "lodash";
import { Uuid } from "../../../../../../@shared/ValueObjects/uuid.vo";
import { prismaClient } from "../../../../../../infra/databases/prisma.config";
import { PartnerCategory, PartnerConfigEntity } from "../../../entities/partner-config.entity";
import { IPartnerConfigRepository } from "../../partner-config.repository";
import { BusinessAccountEntity } from "../../../../../Payments/Accounts/entities/business-account.entity";
import { newDateF } from "../../../../../../utils/date";

export class PartnerConfigPrismaRepository implements IPartnerConfigRepository {
  // async upsert(data: PartnerConfigEntity): Promise<PartnerConfigEntity> {
  //   const partnerConfig = await prismaClient.partnerConfig.upsert({
  //     where:{
  //       uuid: data.uuid.uuid
  //     },
  //     create:{
  //       uuid: data
  //     },
  //     update:{

  //     }
  //   })
  // }

  async create(entity: PartnerConfigEntity): Promise<void> {
    throw new Error("Method not implemented.");
  }
  async update(entity: PartnerConfigEntity): Promise<void> {
    // Primeiro, obtemos os dados brutos da entidade
    const dataToSave = entity.toJSON();

    await prismaClient.partnerConfig.update({
      where: {
        business_info_uuid: dataToSave.business_info_uuid
      },
      data: {
        // Passamos todos os dados do objeto JSON, garantindo que
        // os valores de taxa sejam os inteiros escalados corretos (ex: 15000)
        business_info_uuid: dataToSave.business_info_uuid,
        main_branch: dataToSave.main_branch_uuid, // Assumindo que toJSON retorna main_branch_uuid
        partner_category: dataToSave.partner_category,
        items_uuid: dataToSave.items_uuid,
        admin_tax: dataToSave.admin_tax,
        marketing_tax: dataToSave.marketing_tax,
        use_marketing: dataToSave.use_marketing,
        market_place_tax: dataToSave.market_place_tax,
        use_market_place: dataToSave.use_market_place,
        pending_admin_tax: dataToSave.pending_admin_tax,
        pending_marketing_tax: dataToSave.pending_marketing_tax,
        pending_use_marketing: dataToSave.pending_use_marketing,
        pending_market_place_tax: dataToSave.pending_market_place_tax,
        pending_use_market_place: dataToSave.pending_use_market_place,
        title: dataToSave.title,
        phone: dataToSave.phone,
        description: dataToSave.description,
        sales_type: dataToSave.sales_type,
        dispatch_address_uuid: dataToSave.dispatch_address_uuid,
        updated_at: newDateF(new Date()) // Atualiza sempre a data de modificação
      }
    })
  }
  async find(id: Uuid): Promise<PartnerConfigEntity | null> {
    const config = await prismaClient.partnerConfig.findUnique({
      where: {
        uuid: id.uuid
      }
    })

    if (!config) return null
    return {
      uuid: new Uuid(config.uuid),
      business_info_uuid: new Uuid(config.business_info_uuid),
      main_branch: new Uuid(config.main_branch),
      partner_category: config.partner_category,
      items_uuid: config.items_uuid,
      admin_tax: config.admin_tax,
      marketing_tax: config.marketing_tax,
      use_marketing: config.use_marketing,
      market_place_tax: config.market_place_tax,
      use_market_place: config.use_market_place,
      title: config.title,
      phone: config.phone,
      description: config.description,
      sales_type: config.sales_type,
      cashback_tax: config.cashback_tax,
      pending_admin_tax: config.pending_admin_tax,
      pending_marketing_tax: config.pending_marketing_tax,
      pending_use_marketing: config.pending_use_marketing,
      pending_market_place_tax: config.pending_market_place_tax,
      pending_use_market_place: config.pending_use_market_place,
    } as PartnerConfigEntity
  }

  async findByPartnerId(id: string): Promise<PartnerConfigEntity | null> {
    const config = await prismaClient.partnerConfig.findUnique({
      where: {
        business_info_uuid: id
      }
    })
    if (!config) return null
    return PartnerConfigEntity.hydrate({
      uuid: new Uuid(config.uuid),
      business_info_uuid: new Uuid(config.business_info_uuid),
      main_branch: new Uuid(config.main_branch),
      partner_category: config.partner_category as PartnerCategory[],
      items_uuid: config.items_uuid,
      admin_tax: config.admin_tax || 0,
      marketing_tax: config.marketing_tax || 0,
      use_marketing: config.use_marketing,
      market_place_tax: config.market_place_tax || 0,
      use_market_place: config.use_market_place,
      title: config.title || undefined,
      phone: config.phone || undefined,
      description: config.description || undefined,
      sales_type: config.sales_type || undefined,
      cashback_tax: config.cashback_tax || 0,
      dispatch_address_uuid: config.dispatch_address_uuid || undefined,
      pending_admin_tax: config.pending_admin_tax || undefined,
      pending_marketing_tax: config.pending_marketing_tax || undefined,
      pending_use_marketing: config.pending_use_marketing || undefined,
      pending_market_place_tax: config.pending_market_place_tax || undefined,
      pending_use_market_place: config.pending_use_market_place || undefined,
    });
  }
  findAll(): Promise<PartnerConfigEntity[]> {
    throw new Error("Method not implemented.");
  }

  async createPartnerConfig(data: PartnerConfigEntity, businessAccountEntity: BusinessAccountEntity): Promise<PartnerConfigEntity> {
    console.log("create partner config repositiory: ", data)
    const [config, businessAccount] = await prismaClient.$transaction([
      prismaClient.partnerConfig.create({

        data: {
          uuid: data.uuid.uuid,
          business_info_uuid: data.business_info_uuid.uuid,
          main_branch: data.main_branch.uuid,
          partner_category: data.partner_category,
          items_uuid: data.items_uuid,
          admin_tax: data.admin_tax,
          marketing_tax: data.marketing_tax,
          use_marketing: data.use_marketing,
          market_place_tax: data.market_place_tax,
          use_market_place: data.use_market_place,
          cashback_tax: data.cashback_tax,
          created_at: data.created_at
        }

      }),
      prismaClient.businessAccount.create({
        data: {
          uuid: businessAccountEntity.uuid.uuid,
          balance: businessAccountEntity.balance,
          business_info_uuid: data.business_info_uuid.uuid,
          status: businessAccountEntity.status,
          created_at: data.created_at,
        }
      })

    ])

    return {
      uuid: new Uuid(config.uuid),
      business_info_uuid: new Uuid(config.business_info_uuid),
      partner_category: config.partner_category as PartnerCategory[],
      items_uuid: config.items_uuid,
      admin_tax: config.admin_tax,
      marketing_tax: config.marketing_tax,
      market_place_tax: config.market_place_tax,
      created_at: config.created_at
    } as PartnerConfigEntity
  }

  async findPartnersByCategory(partner_category: string, page: number, limit: number): Promise<any[]> {
    const take = limit; // Quantidade de registros por página
    const skip = (page - 1) * limit; // Quantos registros pular

    const partners = await prismaClient.partnerConfig.findMany({
      where: {
        partner_category: {
          has: partner_category
        }

      },
      include: {
        BusinessInfo: {
          include: {
            Address: true
          }
        },

      },
      skip,
      take
    })
    return partners
  }

  async filterPartnersByAppUser(partner_category?: string, page: number = 1, limit: number = 15, branch_uuid?: string, city?: string, search?: string, item_uuid?: string): Promise<any[]> {
    const take = limit; // Quantidade de registros por página
    const skip = (page - 1) * limit; // Quantos registros pular
    const where: any = {};

    if (partner_category) {
      where.partner_category = {
        has: partner_category,
      };
    }

    if (branch_uuid) {
      where.main_branch = branch_uuid;
    }

    if (city || search) {
      where.BusinessInfo = { Address: {} };

      if (city) {
        where.BusinessInfo.Address.city = city;
      }

      if (search) {
        where.BusinessInfo.OR = [
          { fantasy_name: { contains: search, mode: 'insensitive' } },
          { corporate_reason: { contains: search, mode: 'insensitive' } }
        ];
      }
    }

    if (item_uuid) {
      where.items_uuid = {
        has: item_uuid
      };
    }

    const partners = await prismaClient.partnerConfig.findMany({
      where,
      include: {
        BusinessInfo: {
          include: {
            Address: true
          }
        }
      },
      skip,
      take
    })
    return partners
  }

  async findByBusinessInfoId(businessInfoUuid: string): Promise<any> {
    return await prismaClient.partnerConfig.findUnique({
      where: {
        business_info_uuid: businessInfoUuid
      },
      include: {
        DispatchAddress: true
      }
    })
  }
}
