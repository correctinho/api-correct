import { OnboardingPixPrismaRepository } from "../../repositories/implementations/onboarding-pix-prisma.repository";
import { GetOnboardingFeeController } from "./get-onboarding-fee.controller";
import { GetOnboardingFeeUseCase } from "./get-onboarding-fee.usecase";

const onboardingPixRepository = new OnboardingPixPrismaRepository();
const getOnboardingFeeUseCase = new GetOnboardingFeeUseCase(onboardingPixRepository);
const getOnboardingFeeController = new GetOnboardingFeeController(getOnboardingFeeUseCase);

export { getOnboardingFeeController };
