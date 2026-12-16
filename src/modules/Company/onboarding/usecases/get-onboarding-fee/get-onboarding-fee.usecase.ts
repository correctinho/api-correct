import { IOnboardingPixRepository } from "../../repositories/IOnboardingPixRepository";
import { getOnboardingFeeCents } from "../onboarding-fee";

export class GetOnboardingFeeUseCase {
    constructor(private repository: IOnboardingPixRepository) { }

    async execute(): Promise<{ fee_cents: number }> {
        return { fee_cents: await getOnboardingFeeCents(this.repository) };
    }
}
