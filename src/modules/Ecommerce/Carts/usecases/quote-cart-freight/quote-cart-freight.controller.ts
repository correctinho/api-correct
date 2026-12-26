import { Request, Response } from "express";
import { QuoteCartFreightUseCase } from "./quote-cart-freight.usecase";

export class QuoteCartFreightController {
    constructor(private useCase: QuoteCartFreightUseCase) { }

    async handle(req: Request, res: Response) {
        try {
            const { uuid } = req.params;

            const {
                destination_lat,
                destination_lng,
                destination_street,
                destination_number,
                destination_complement,
                destination_neighborhood,
                destination_cep,
                destination_city,
                destination_state,
                destination_country
            } = req.body;

            const result = await this.useCase.execute({
                cart_uuid: uuid,
                user_info_uuid: req.appUser.user_info_uuid,
                destination_lat,
                destination_lng,
                destination_street,
                destination_number,
                destination_complement,
                destination_neighborhood,
                destination_cep,
                destination_city,
                destination_state,
                destination_country
            });
            return res.json(result);
        } catch (error: any) {
            const statusCode = error.statusCode || (error.message.includes("não encontrado") ? 404 : 400);
            return res.status(statusCode).json({ error: error.message });
        }
    }
}