import { TitanMailProvider } from "../../../../../infra/providers/MailProvider/implementations/TitanMailProvider";
import { BusinessRegisterPrismaRepository } from "../../repositories/implementations/business-first-register.prisma.repository";
import { RequestAccessLinkController } from "./request-access-link.controller";
import { RequestAccessLinkUseCase } from "./request-access-link.usecase";

const businessRegisterRepository = new BusinessRegisterPrismaRepository();
const mailProvider = new TitanMailProvider();
const requestAccessLinkUseCase = new RequestAccessLinkUseCase(businessRegisterRepository, mailProvider);
const requestAccessLinkController = new RequestAccessLinkController(requestAccessLinkUseCase);

export { requestAccessLinkController };
