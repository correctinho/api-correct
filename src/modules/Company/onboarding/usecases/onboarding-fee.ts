import { CustomError } from "../../../../errors/custom.error";
import { IOnboardingPixRepository } from "../repositories/IOnboardingPixRepository";

const DEFAULT_ONBOARDING_FEE_CENTS = 20000;

export async function getOnboardingFeeCents(repository: IOnboardingPixRepository): Promise<number> {
    const configValue = await repository.getSystemConfig("ONBOARDING_FEE_CENTS");
    const feeCents = configValue ? parseInt(configValue, 10) : DEFAULT_ONBOARDING_FEE_CENTS;

    if (isNaN(feeCents)) {
        throw new CustomError("Configuração de taxa inválida no sistema", 500);
    }
    return feeCents;
}
