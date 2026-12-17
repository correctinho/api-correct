import { Request, Response } from "express";
import { GetOnboardingFeeUseCase } from "./get-onboarding-fee.usecase";

export class GetOnboardingFeeController {
    constructor(private useCase: GetOnboardingFeeUseCase) { }

    async handle(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.useCase.execute();
            return res.status(200).json(result);
        } catch (error: any) {
            return res.status(error.statusCode || 500).json({ error: error.message });
        }
    }
}
