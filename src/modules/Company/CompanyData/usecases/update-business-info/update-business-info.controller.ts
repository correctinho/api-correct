import { Request, Response } from "express";
import { ICompanyDataRepository } from "../../repositories/company-data.repository";
import { UpdateBusinessInfoUsecase } from "./update-business-info.usecase";
import { CompanyDataEntity } from "../../entities/company-data.entity";

export class UpdateBusinessInfoController {
    constructor(
        private businessInfoRepository: ICompanyDataRepository,

    ){}

    async handle(req: Request, res: Response){
        try{
            const data = req.body
            const uuid = req.query.business_info_uuid as string

            const updateBusinessInfoUsecase = new UpdateBusinessInfoUsecase(this.businessInfoRepository)

            const result = await updateBusinessInfoUsecase.execute(uuid, data)
            return res.json(result)

        }catch(err: any){
            return res.status(err.statusCode || 500).json({
                error: err.message
            })
        }
    }
}
