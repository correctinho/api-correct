import { Request, Response } from "express";
import { RequestAccessLinkUseCase } from "./request-access-link.usecase";

export class RequestAccessLinkController {
    constructor(private requestAccessLinkUseCase: RequestAccessLinkUseCase) { }

    async handle(req: Request, res: Response): Promise<Response> {
        try {
            const result = await this.requestAccessLinkUseCase.execute(req.body?.document);
            return res.status(200).json(result);
        } catch (error: any) {
            return res.status(error.statusCode || 500).json({ error: error.message });
        }
    }
}
