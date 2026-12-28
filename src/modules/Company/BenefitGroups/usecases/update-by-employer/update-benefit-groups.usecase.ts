import { Uuid } from "../../../../../@shared/ValueObjects/uuid.vo";
import { CustomError } from "../../../../../errors/custom.error";
import { IAppUserInfoRepository } from "../../../../AppUser/AppUserManagement/repositories/app-user-info.repository";
import { BenefitGroupsEntity } from "../../entities/benefit-groups.entity";
import { IBenefitGroupsRepository } from "../../repositories/benefit-groups.repository";
import { InputUpdateBenefitGroupsDTO, OutputUpdateBenefitGroupsDTO } from "./dto/update-benefit-groups.dto"
import { IBusinessItemDetailsRepository } from "../../../BusinessItemsDetails/repositories/business-item-details.repository";
import { IAppUserItemRepository } from "../../../../AppUser/AppUserManagement/repositories/app-user-item-repository";


export class UpdateBenefitGroupsUsecase {
  constructor(
    private benefitGroupsRepository: IBenefitGroupsRepository,
    private userInfoRepository: IAppUserInfoRepository,
    private employerItemsRepository: IBusinessItemDetailsRepository,
    private appUserItemRepository: IAppUserItemRepository
  ) { }

  async execute(data: InputUpdateBenefitGroupsDTO): Promise<OutputUpdateBenefitGroupsDTO> {
    if(!data.uuid) throw new CustomError("Group uuid is required", 400)

    //find group by id
    const group = await this.benefitGroupsRepository.find(new Uuid(data.uuid))
    if(!group) throw new CustomError("Group not found", 404)

    //check if group belongs to admin
    if(group.business_info_uuid.uuid !== data.business_info_uuid) throw new CustomError("Unauthorized access", 403)

    
    const valueChanged = data.value !== undefined && data.value !== group.value
    const previousGroupLimit = Math.round(group.value * 100)

    group.changeGroupName(data.group_name)
    group.changeValue(data.value)

    // O grupo serve para o RH alterar o limite de vários colaboradores de uma vez: quando o valor muda, grupo e membros
    // são gravados na MESMA transação, com a regra do limite pós-pago (aumento na hora, redução no próximo ciclo).
    let members_updated = { increased: 0, scheduled: 0, unchanged: 0 }
    if (valueChanged) {
      members_updated = await this.appUserItemRepository.updateGroupAndApplyLimitToMembers({
        groupUuid: group.uuid.uuid,
        businessInfoUuid: data.business_info_uuid,
        groupName: group.group_name,
        newLimit: Math.round(group.value * 100),
        previousGroupLimit,
      })
    } else {
      await this.benefitGroupsRepository.update(group)
    }

    return {
      uuid: group.uuid.uuid,
      group_name: group.group_name,
      employerItemDetails_uuid: group.employer_item_details_uuid.uuid,
      value: group.value,
      business_info_uuid: group.business_info_uuid.uuid,
      created_at: group.created_at,
      updated_at: group.updated_at,
      members_updated
    }
  }


}
