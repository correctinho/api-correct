import { Router } from "express";
import { businessRegisterController } from "../../modules/Company/BusinessFirstRegister/usecases/business-first-register";
import { businessRegisterSelfServiceController } from "../../modules/Company/BusinessFirstRegister/usecases/business-first-register-self-service";
import { correctIsAuth } from "../../infra/shared/middlewares/CorrectAdmin/correct-admin-auth.middleware";
import { businessRegisterByCorrectController } from "../../modules/Company/BusinessFirstRegister/usecases/business-first-register-by-correct";
import { generateOnboardingPixController } from "../../modules/Company/onboarding/usecases/generate-onboarding-pix";
import { checkBusinessStatusController } from "../../modules/Company/BusinessFirstRegister/usecases/check-business-status";
import { getPublicContractController } from "../../modules/Company/BusinessFirstRegister/usecases/get-public-contract";
import { signPublicContractController } from "../../modules/Company/BusinessFirstRegister/usecases/sign-public-contract";
import { requestAccessLinkController } from "../../modules/Company/BusinessFirstRegister/usecases/request-access-link";
import { getOnboardingFeeController } from "../../modules/Company/onboarding/usecases/get-onboarding-fee";
import { registrationAccess } from "../../infra/shared/middlewares/BusinessRegistration/registration-access.middleware";
import { rateLimit } from "../../infra/shared/middlewares/rate-limit.middleware";
// import { deleteCompanyDataController } from "../../modules/Company/CompanyData/usecases/delete-company-data";

export const businessRegisterRouter = Router()

const registerLimit = rateLimit({ name: 'business-register', max: 5, windowSeconds: 600 })
const checkLimit = rateLimit({ name: 'business-check', max: 10, windowSeconds: 60 })
const accessLinkLimit = rateLimit({ name: 'business-access-link', max: 5, windowSeconds: 900 })
// Por documento, para ninguém lotar a caixa de e-mail de um parceiro trocando de IP
const accessLinkDocumentLimit = rateLimit({
    name: 'business-access-link-document', max: 3, windowSeconds: 900,
    key: (req) => String(req.body?.document || '').replace(/\D/g, '')
})
const onboardingPixLimit = rateLimit({
    name: 'business-onboarding-pix', max: 5, windowSeconds: 600,
    key: (req) => req.params.uuid
})

//create company data
businessRegisterRouter.post('/business/register', registerLimit, async (request, response) => {
    await businessRegisterSelfServiceController.handle(request, response)
})

//create company data by correct admin/user
businessRegisterRouter.post('/business/register/correct', correctIsAuth, async (request, response) => {
    await businessRegisterController.handle(request, response)
})

//generate onboarding pix
businessRegisterRouter.post('/business/:uuid/onboarding-pix', registrationAccess, onboardingPixLimit, async (request, response) => {
    await generateOnboardingPixController.handle(request, response)
})

//onboarding fee shown before generating the pix
businessRegisterRouter.get('/business/:uuid/onboarding-fee', registrationAccess, async (request, response) => {
    await getOnboardingFeeController.handle(request, response)
})

//check business status
businessRegisterRouter.get('/business/check/:document', checkLimit, async (request, response) => {
    await checkBusinessStatusController.handle(request, response)
})

//send the follow-up link to the registered email
businessRegisterRouter.post('/business/access-link', accessLinkLimit, accessLinkDocumentLimit, async (request, response) => {
    await requestAccessLinkController.handle(request, response)
})

// get public contract
businessRegisterRouter.get('/business/:uuid/contract', registrationAccess, async (request, response) => {
    await getPublicContractController.handle(request, response)
})

// sign public contract
businessRegisterRouter.post('/business/:uuid/sign-contract', registrationAccess, async (request, response) => {
    await signPublicContractController.handle(request, response)
})
