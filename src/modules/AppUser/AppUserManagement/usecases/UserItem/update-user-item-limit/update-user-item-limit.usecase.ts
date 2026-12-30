import { CustomError } from "../../../../../../errors/custom.error";
import { ChangeLimitResult } from "../../../../../../infra/databases/postpaid-limit";
import { IAppUserItemRepository } from "../../../repositories/app-user-item-repository";
import { InputUpdateUserItemLimitDTO } from "./dto/update-user-item-limit.dto";

// Regra do limite pós-pago (ver docs/pagamentos/mapa-fluxos-de-dinheiro.md, seção 12):
//  - aumento vale na hora (soma a diferença ao saldo disponível, com extrato; o consumo do ciclo continua contando);
//  - redução nunca vale na hora: fica agendada e é aplicada na virada do ciclo.
export class UpdateUserItemLimitUsecase {
    constructor(private appUserItemRepository: IAppUserItemRepository) { }

    async execute(input: InputUpdateUserItemLimitDTO): Promise<ChangeLimitResult> {
        if (!input.user_item_uuid || !input.business_info_uuid || input.new_limit === undefined) {
            throw new CustomError("Dados incompletos para atualizar o limite.", 400);
        }

        return this.appUserItemRepository.changePostpaidLimit({
            userItemUuid: input.user_item_uuid,
            businessInfoUuid: input.business_info_uuid,
            newLimit: input.new_limit,
        });
    }
}
