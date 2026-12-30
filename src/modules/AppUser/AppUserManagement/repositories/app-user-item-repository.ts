import { UserItemEventType } from "@prisma/client";
import RepositoryInterface from "../../../../@shared/domain/repository/repository-interface";
import { AppUserItemEntity } from "../entities/app-user-item.entity";
import { Uuid } from "../../../../@shared/ValueObjects/uuid.vo";
import { ChangeLimitResult } from "../../../../infra/databases/postpaid-limit";

export type InputListCollaboratorsRepoDTO = {
    business_info_uuid: string;
    item_uuid: string;
    page: number;
    limit: number;
    status?: string; // opcional
    search?: string; // Busca por nome, CPF ou internal_code
}

export type AppUserItemWithDetails = AppUserItemEntity & {
    UserInfo?: {
        full_name: string;
        document: string;
        Employee?: { company_internal_code: string | null }[];
    };
    BenefitGroups?: {
        group_name: string;
    };
    // Pós-pago, em centavos: limite vigente neste ciclo (ou o do grupo, se ainda não definido) e redução agendada para o próximo ciclo
    current_limit?: number | null;
    next_cycle_limit?: number | null;
}

// Resumo da ativação/alteração de limite em lote: ativados (primeira ativação ou reativação), limites aumentados (já valem),
// reduções agendadas (valem no próximo ciclo), reduções agendadas canceladas e sem alteração.
// As categorias não são exclusivas: reativar um bloqueado com limite novo conta em 'activated' e também na do limite.
export type ActivateManyResult = { activated: number; increased: number; scheduled: number; scheduleCancelled: number; unchanged: number };

export interface IAppUserItemRepository extends RepositoryInterface<AppUserItemEntity>{
  findByItemUuidAndUserInfo(userInfoId: string, itemId: string):Promise<AppUserItemEntity | null>
  findAllUserItems(userInfoId: string): Promise<AppUserItemEntity[] | []>
  findAllUserItemsByEmployer(userInfoId: string, businessInfoId: string): Promise<AppUserItemEntity[] | []>
  findItemByEmployeeAndBusiness(userInfoId: string, business_info_uuid: string, itemId: string):Promise<AppUserItemEntity | null>
  findDebitUserItem(userInfoId: string): Promise<AppUserItemEntity | null>
  findUserItemsWithBenefitGroupsByEmployerAndUserInfoIds(employerUuid: string, userInfoUuids: string[]): Promise<AppUserItemEntity[]>
  updateBalanceAndHistory(userItemUuid: string, newBalanceInCents: number,previousBalanceInCents: number,transactionUuid: string | null, eventType: UserItemEventType): Promise<void>;
  findSpecificUserItem(userInfoId: string, itemId: string, businessInfoId: string | null): Promise<AppUserItemEntity | null>;
  upsert(entity: AppUserItemEntity): Promise<void>;
  updateStatusBulk(uuids: Uuid[], newStatus: string): Promise<void>;
  // Grava só status, datas e motivos de bloqueio/cancelamento. Nunca mexe no saldo (um pagamento simultâneo não pode ser desfeito).
  updateStatusFields(entity: AppUserItemEntity): Promise<void>;
  // Troca de limite do pós-pago: aumento vale na hora (soma a diferença, com extrato); redução fica agendada para o próximo ciclo.
  changePostpaidLimit(input: { userItemUuid: string; businessInfoUuid: string; newLimit: number }): Promise<ChangeLimitResult>;
  // Editar o valor do grupo: aplica a regra de limite (aumento na hora, redução no próximo ciclo) a cada colaborador ativo do grupo.
  // Grava o novo valor/nome do grupo E aplica o limite aos membros na MESMA transação (ou tudo, ou nada).
  updateGroupAndApplyLimitToMembers(input: { groupUuid: string; businessInfoUuid: string; groupName: string; newLimit: number; previousGroupLimit: number }): Promise<{ increased: number; scheduled: number; unchanged: number }>;
  // Ativa um benefício que já existe (status, grupo) e, se creditTo vier, leva o saldo a esse valor COM extrato. Nunca grava o saldo lido antes.
  activateWithCredit(entity: AppUserItemEntity, opts: { creditTo: number | null; cycleLimit: number | null }): Promise<void>;
  // Cria o benefício já ativo, com o saldo inicial entrando por crédito com extrato.
  createActivatedWithCredit(entity: AppUserItemEntity, opts: { cycleLimit: number | null }): Promise<void>;
  activateManyByBusinessAndItem(
    business_info_uuid: string,
    item_uuid: string,
    users: { user_info_uuid: string, custom_value?: number }[]
): Promise<ActivateManyResult>
  findAllByItemAndBusinessPaginated(
        params: InputListCollaboratorsRepoDTO
    ): Promise<{ items: AppUserItemWithDetails[]; total: number }>;
findAllActiveByBusinessAndItem(
        businessInfoUuid: string, 
        itemUuid: string
    ): Promise<AppUserItemEntity[]>;
findManyByUuids(uuids: string[]): Promise<AppUserItemEntity[]>
findItemsWithExpiredGracePeriod(referenceDate: Date): Promise<AppUserItemEntity[]>
}
