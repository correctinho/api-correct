import { Request, Response } from "express";
import { ListAppUsersByAdminUsecase } from "./list-app-users-by-admin.usecase";

export class ListAppUsersByAdminController {
    constructor(private readonly usecase: ListAppUsersByAdminUsecase) {}

    async handle(request: Request, response: Response): Promise<Response> {
        try {
            const result = await this.usecase.execute(Number(request.query.page ?? 1));

            return response.status(200).json(result);
        } catch (error: any) {
            return response.status(error.statusCode || 500).json({ error: error.message });
        }
    }
}
