import { Request, Response } from 'express';
import { IBenefitsRepository } from '../../repositories/benefit.repository';
import { UpdateBenefitUsecase } from './update-benefit.usercase';
import { Uuid } from '../../../../@shared/ValueObjects/uuid.vo';

export class UpdateBenefitController {
    constructor(private BenefitsRepository: IBenefitsRepository) { }

    async handle(req: Request, res: Response) {
        try {
            const data = req.body;
            data.uuid = new Uuid(req.params.uuid)
            const updateBenefitUsecase = new UpdateBenefitUsecase(
                this.BenefitsRepository
            );
            const resp = await updateBenefitUsecase.execute(data);

            return res.status(200).json(resp);
        } catch (err: any) {
            return res.status(err.statusCode || 500).json({
                error: err.message,
            });
        }
    }
}
