
import { Request, Response } from "express";
import { UpdateUserItemLimitUsecase } from "./update-user-item-limit.usecase";

export class UpdateUserItemLimitController {
    constructor(private usecase: UpdateUserItemLimitUsecase) { }

    async handle(request: Request, response: Response): Promise<Response> {
        try {
            const { user_item_uuid, new_limit } = request.body;
            const business_info_uuid = request.companyUser.businessInfoUuid;

            const result = await this.usecase.execute({
                user_item_uuid,
                business_info_uuid,
                new_limit
            });

            const messages = {
                increased: "Limite aumentado. O novo valor já está valendo.",
                scheduled: "Redução agendada. O novo limite passa a valer no próximo ciclo.",
                schedule_cancelled: "Redução agendada cancelada. O limite atual foi mantido.",
                unchanged: "O limite já é este valor. Nada foi alterado.",
            };
            return response.status(200).json({ message: messages[result.outcome], ...result });
        } catch (error: any) {
            return response.status(error.statusCode || 500).json({ error: error.message });
        }
    }
}
