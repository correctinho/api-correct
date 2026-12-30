import { dismissEmployeeController } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/dismiss-employee";
import { createMassRegistrationController } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/create-mass-registration";
import { Router, request, response } from "express";
import uploadConfig from '../../infra/shared/multer/multer.csv.memory.config'
import multer from 'multer'
import { authenticateAppUserController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/app-user-authentication";
import { withdrawalsController } from "../../modules/Withdrawals/presentation/withdrawals.factory";
import { appUserIsAuth } from "../../infra/shared/middlewares/AppUser/app-user-auth.middleware";
import { userDetailsController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/app-user-details";
import { createDocumentsController } from "../../modules/AppUser/AppUserManagement/usecases/DocumentsValidation/create-documents-validation";
import { appUserAuthSignUpController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/app-user-signup";
import { getByDocumentController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/get-by-document";
import { createUserInfoController } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/create-user-info";
import { createUserAddressController } from "../../modules/AppUser/AppUserManagement/usecases/UserAddress/create-app-user-address";
import { correctIsAuth } from "../../infra/shared/middlewares/CorrectAdmin/correct-admin-auth.middleware";
import { createAppUserByCorrectController } from "../../modules/AppUser/UserByCorrect/usecases/create-appuser-data-by-correct";
import { companyIsAuth } from "../../infra/shared/middlewares/CompanyAdmin/company-admin-auth.middlware";
import { getUsersByAdmin } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/get-users-by-business-admin";
import { getSingleUserByAdmin } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/get-single-user-by-business-admin";
import { getUserInfobyUser } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/get-user-info-by-user";
import { getUserAddressController } from "../../modules/AppUser/AppUserManagement/usecases/UserAddress/get-app-user-address";
import { updateUserAddressController } from "../../modules/AppUser/AppUserManagement/usecases/UserAddress/update-app-user-address";
import { createUserInfoByEmployerController } from "../../modules/AppUser/AppUserManagement/usecases/UserInfo/create-user-info-by-employer";
import { setTransactionPinController } from "../../modules/AppUser/AppUserManagement/usecases/TransactionPIN/set-transaction-pin";
import { uploadImage } from "../../infra/shared/multer/multer-memory.config";
import { createDocumentsE2ETestsController } from "../../modules/AppUser/AppUserManagement/usecases/DocumentsValidation/create-documents-validation/index-for-tests";
import { verifyEmailController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/verify-email";
import { resendEmailVerificationController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/resend-email-verification";
import { sendForgotPassword } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/password-recovery/send-forgot-password-email";
import { resetPasswordController } from "../../modules/AppUser/AppUserManagement/usecases/UserAuth/password-recovery/reset-password";
import { getAppUserOverviewByAdminController } from "../../modules/AppUser/UserByCorrect/usecases/get-app-user-overview-by-admin";
import { listAppUsersByAdminController } from "../../modules/AppUser/UserByCorrect/usecases/list-app-users-by-admin";
import { requireCorrectAdmin } from "../../infra/shared/middlewares/CorrectAdmin/require-correct-admin.middleware";
import { getDocumentValidationByAdminController } from "../../modules/AppUser/AppUserManagement/usecases/DocumentsValidation/get-document-validation-by-admin";
import { updateDocumentValidationStatusByAdminController } from "../../modules/AppUser/AppUserManagement/usecases/DocumentsValidation/update-document-validation-status-by-admin";

const appUserRouter = Router()
const upload = multer(uploadConfig.upload())


//**********User Auth*********** */

//sign up user
appUserRouter.post('/app-user', async (request, response) => {
    await appUserAuthSignUpController.handle(request, response)
})

//Login AppUser
appUserRouter.post("/login-app-user", async (request, response) => {
    await authenticateAppUserController.handle(request, response)
})

//User details Authenticated by user
// saque da carteira Correct: pedir (com PIN), ver histórico e limites, cancelar enquanto estiver Solicitado
appUserRouter.post("/app-user/withdrawals", appUserIsAuth, (req, res) => withdrawalsController.request(req, res));
appUserRouter.get("/app-user/withdrawals", appUserIsAuth, (req, res) => withdrawalsController.listMine(req, res));
appUserRouter.post("/app-user/withdrawals/:uuid/cancel", appUserIsAuth, (req, res) => withdrawalsController.cancel(req, res));

appUserRouter.get("/app-user", appUserIsAuth, async (request, response) => {
    await userDetailsController.handle(request, response)
})

//Set User Authenticated Transaction PIN
appUserRouter.post("/app-user/transaction-pin", appUserIsAuth, async (request, response) => {
    await setTransactionPinController.handle(request, response)
})

//Verify Email
appUserRouter.post("/app-user/verify-email", async (request, response) => {
    await verifyEmailController.handle(request, response)
})

//Resend Email Verification
appUserRouter.post("/app-user/resend-verification-email", async (request, response) => {
    await resendEmailVerificationController.handle(request, response)
})

//Reset Password - Send Forgot Password Mail
appUserRouter.post("/app-user/forgot-password", async (request, response) => {
    await sendForgotPassword.handle(request, response)
})

appUserRouter.post("/app-user/reset-password", async (request, response) => {
    await resetPasswordController.handle(request, response)
})

//**********User Info*********** */

//user Details by document - TESTED
appUserRouter.get("/app-user/document/:document", async (request, response) => {
    await getByDocumentController.handle(request, response)
})

//register user info by authenticated user - TESTED
appUserRouter.post("/app-user/info", appUserIsAuth, async (request, response) => {
    await createUserInfoController.handle(request, response)
})


//get user info by user - TESTED
appUserRouter.get("/app-user/info", appUserIsAuth, async (request, response) => {
    await getUserInfobyUser.handle(request, response)
})


//Register app users by Correct - TESTED
appUserRouter.post("/app-users-by-correct", correctIsAuth, upload.single('file'), async (request, response) => {
    await createAppUserByCorrectController.handle(request, response)
})

//Get app users by business admin - TESTED
appUserRouter.get("/business-admin/app-users", companyIsAuth, async (request, response) => {
    await getUsersByAdmin.handle(request, response)
})

//Get user details by business admin - TESTED
appUserRouter.get("/app-user/business-admin", companyIsAuth, async (request, response) => {
    await getSingleUserByAdmin.handle(request, response)
})

//Register single employee by company admin
appUserRouter.post("/app-user/business-admin", companyIsAuth, async (request, response) => {
  await createUserInfoByEmployerController.handle(request, response)
})

//Dismiss employee by business admin
appUserRouter.post("/app-user/business-admin/:employee_uuid/dismiss", companyIsAuth, async (request, response) => {
  await dismissEmployeeController.handle(request, response)
})


//**********User Address*********** */

//create app user address by authenticated user
appUserRouter.post("/app-user/address", appUserIsAuth, async (request, response) => {
    await createUserAddressController.handle(request, response)
})

//get app user address by authenticated user
appUserRouter.get("/app-user/address", appUserIsAuth, async (request, response) => {
    await getUserAddressController.handle(request, response)
})

//update appuser address by authenticated user
appUserRouter.put("/app-user/address", appUserIsAuth, async (request, response) => {
    await updateUserAddressController.handle(request, response)
})

//**********Document Validation*********** */

//create documents for validation
appUserRouter.post(
  '/app-user/document-validation',
  appUserIsAuth,
  uploadImage.fields([ // <--- USE ESTE 'uploadImage'
    { name: 'selfie', maxCount: 1 },
    { name: 'document_front', maxCount: 1 },
    { name: 'document_back', maxCount: 1 },
    { name: 'document_selfie', maxCount: 1 },
  ]),
  async (request, response) => {
    await createDocumentsController.handle(request, response);
  }
);


//this endpoint must be used only for e2e tests purposes
appUserRouter.post(
  '/app-user/document-validation/e2e-test',
  appUserIsAuth,
  uploadImage.fields([ // <--- USE ESTE 'uploadImage'
    { name: 'selfie', maxCount: 1 },
    { name: 'document_front', maxCount: 1 },
    { name: 'document_back', maxCount: 1 },
    { name: 'document_selfie', maxCount: 1 },
  ]),
  async (request, response) => {
    await createDocumentsE2ETestsController.handle(request, response);
  }
);

//**********Admin Correct Routes*********** */

appUserRouter.get("/admin/app-users", correctIsAuth, requireCorrectAdmin, async (request, response) => {
    await listAppUsersByAdminController.handle(request, response);
});

appUserRouter.get("/admin/app-users/:document", correctIsAuth, requireCorrectAdmin, async (request, response) => {
    await getAppUserOverviewByAdminController.handle(request, response);
});

appUserRouter.get("/admin/app-users/:user_info_uuid/documents", correctIsAuth, requireCorrectAdmin, async (request, response) => {
    await getDocumentValidationByAdminController.handle(request, response);
});

appUserRouter.patch("/admin/app-users/document-validation/:user_info_uuid", correctIsAuth, requireCorrectAdmin, async (request, response) => {
    await updateDocumentValidationStatusByAdminController.handle(request, response);
});

appUserRouter.post("/app-user/mass-registration", companyIsAuth, upload.single("file"), async (request, response) => {
    await createMassRegistrationController.handle(request, response)
})

export { appUserRouter }
