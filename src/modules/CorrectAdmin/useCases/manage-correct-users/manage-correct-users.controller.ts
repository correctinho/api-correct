import { Request, Response } from "express"
import { ManageCorrectUsersUsecase } from "./manage-correct-users.usecase"

export class ManageCorrectUsersController {
    constructor(private readonly usecase: ManageCorrectUsersUsecase) { }

    list = (req: Request, res: Response) =>
        this.respond(res, () => this.usecase.list(Number(req.query.page ?? 1)))

    updateProfile = (req: Request, res: Response) =>
        this.respond(res, () => this.usecase.updateProfile(req.correctAdmin.correctAdminId.toString(), req.params.uuid, req.body ?? {}))

    resetPassword = (req: Request, res: Response) =>
        this.respond(res, async () => {
            await this.usecase.resetPassword(req.params.uuid, req.body?.password)
            return { message: "Senha alterada" }
        })

    setActive = (req: Request, res: Response) =>
        this.respond(res, () => this.usecase.setActive(req.correctAdmin.correctAdminId.toString(), req.params.uuid, req.body?.isActive))

    private async respond(res: Response, action: () => Promise<unknown>) {
        try {
            return res.status(200).json(await action())
        } catch (error: any) {
            const status = error.statusCode || 500
            return res.status(status).json({ error: status === 500 ? "Erro interno" : error.message })
        }
    }
}
