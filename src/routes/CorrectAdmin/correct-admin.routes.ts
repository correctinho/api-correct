import { updateMassRegistrationController } from "../../modules/CorrectAdmin/useCases/mass-registration-requests/update-mass-registration";
import uploadConfig from '../../infra/shared/multer/multer.csv.memory.config';
import multer = require('multer');

const upload = multer(uploadConfig.upload());
import { downloadMassRegistrationController } from "../../modules/CorrectAdmin/useCases/mass-registration-requests/download-mass-registration";
import { listMassRegistrationsController } from "../../modules/CorrectAdmin/useCases/mass-registration-requests/list-mass-registrations";
import { processMassRegistrationController } from "../../modules/CorrectAdmin/useCases/mass-registration-requests/process-mass-registration";
import { Router } from "express";
import { createCorrectAdminController } from "../../modules/CorrectAdmin/useCases/create-correct-admin";
import { authAdminController } from "../../modules/CorrectAdmin/useCases/authenticate-admin";
import { correctIsAuth } from "../../infra/shared/middlewares/CorrectAdmin/correct-admin-auth.middleware";
import { adminInvoiceReportController } from "../../modules/Invoices/presentation";
import { requireCorrectAdmin } from "../../infra/shared/middlewares/CorrectAdmin/require-correct-admin.middleware";
import { manageCorrectUsersController } from "../../modules/CorrectAdmin/useCases/manage-correct-users";
import { findCorrectAdminController } from "../../modules/CorrectAdmin/useCases/find-correct-admin";
import { createCorrectSellerController } from "../../modules/CorrectAdmin/useCases/create-correct-seller-by-admin";
import { getCorrectAdminAccount } from "../../modules/Payments/Accounts/usecases/correctAdmin/get-correct-admin-account";
import { listPartnerController, listEmployerController, getEmployerDetailsController, getBusinessDetailController, approveBusinessController, resendAccessController, markContractSignedController, manualPaymentController, generateContractPdfController } from "../../modules/business/presentation/controllers";

import { ListTransactionsPrismaRepository } from "../../modules/Payments/Transactions/infra/databases/prisma/repositories/list-transactions.prisma.repository";
import { ListTransactionsUsecase } from "../../modules/Payments/Transactions/application/usecases/list-transactions.usecase";
import { ListTransactionsController } from "../../modules/Payments/Transactions/presentation/controllers/list-transactions.controller";

import { InvoicesPrismaRepository } from "../../modules/Invoices/infra/databases/prisma/repositories/invoices.prisma.repository";
import { ListInvoicesUsecase } from "../../modules/Invoices/application/usecases/list-invoices.usecase";
import { PayInvoiceUsecase } from "../../modules/Invoices/application/usecases/pay-invoice.usecase";
import { ListInvoicesController } from "../../modules/Invoices/presentation/controllers/list-invoices.controller";
import { invoiceProofController } from "../../modules/Invoices/presentation/invoice-proof.factory";
import { correctAccountEntriesController } from "../../modules/CorrectAccountEntries/presentation/correct-account-entries.factory";
import { cashReconciliationController } from "../../modules/CashReconciliation/presentation/cash-reconciliation.factory";
import { withdrawalsController } from "../../modules/Withdrawals/presentation/withdrawals.factory";
import { receiveWithdrawalProofFile } from "../../modules/Withdrawals/presentation/withdrawals.controller";
import { manualCreditsController } from "../../modules/ManualCredits/presentation/manual-credits.factory";
import { InvoiceAlertController } from "../../modules/Invoices/presentation/controllers/invoice-alert.controller";
import { SetPostpaidSuspensionUsecase } from "../../modules/Invoices/application/usecases/set-postpaid-suspension.usecase";
import { GetInvoiceAlertUsecase } from "../../modules/Invoices/application/usecases/get-invoice-alert.usecase";
import { InvoiceDueDateController } from "../../modules/Invoices/presentation/controllers/invoice-due-date.controller";
import { UpdateInvoiceDueDateUsecase } from "../../modules/Invoices/application/usecases/update-invoice-due-date.usecase";
import { UpdateCompanyInvoiceDueDaysUsecase } from "../../modules/Invoices/application/usecases/update-company-invoice-due-days.usecase";
import { PayInvoiceController } from "../../modules/Invoices/presentation/controllers/pay-invoice.controller";
import { updatePartnerTaxesController } from "../../modules/Company/PartnerConfig/usecases/update-partner-taxes";
import { getDashboardStatsController } from "../../modules/Dashboard/usecases/get-dashboard-stats";

const correctAdminRouter = Router()

const listTransactionsRepository = new ListTransactionsPrismaRepository();
const listTransactionsUsecase = new ListTransactionsUsecase(listTransactionsRepository);
const listTransactionsController = new ListTransactionsController(listTransactionsUsecase);

const invoicesRepository = new InvoicesPrismaRepository();
const listInvoicesUsecase = new ListInvoicesUsecase(invoicesRepository);
const payInvoiceUsecase = new PayInvoiceUsecase(invoicesRepository);
const listInvoicesController = new ListInvoicesController(listInvoicesUsecase);
const payInvoiceController = new PayInvoiceController(payInvoiceUsecase);
const invoiceAlertController = new InvoiceAlertController(new SetPostpaidSuspensionUsecase(invoicesRepository), new GetInvoiceAlertUsecase(invoicesRepository));
const invoiceDueDateController = new InvoiceDueDateController(new UpdateInvoiceDueDateUsecase(invoicesRepository), new UpdateCompanyInvoiceDueDaysUsecase(invoicesRepository));

import { generateEmployerInvoicesJob } from "../../modules/CronJobs/Invoices/GenerateInvoicesJob";

correctAdminRouter.get('/admin/debug/execute-billing-job', async (request, response) => {
  await generateEmployerInvoicesJob.execute();
  return response.status(200).send({ message: "Job executado com sucesso" });
});

// Só um administrador logado cria outro. O primeiro de um banco vazio é criado direto no banco.
correctAdminRouter.post('/admin', correctIsAuth, requireCorrectAdmin, async (request, response) => {
  await createCorrectAdminController.handle(request, response)
})

// Usuários da plataforma (administradores e operadores)
correctAdminRouter.get('/admin/users', correctIsAuth, requireCorrectAdmin, async (request, response) => {
  await manageCorrectUsersController.list(request, response)
})

correctAdminRouter.patch('/admin/users/:uuid', correctIsAuth, requireCorrectAdmin, async (request, response) => {
  await manageCorrectUsersController.updateProfile(request, response)
})

correctAdminRouter.patch('/admin/users/:uuid/password', correctIsAuth, requireCorrectAdmin, async (request, response) => {
  await manageCorrectUsersController.resetPassword(request, response)
})

correctAdminRouter.patch('/admin/users/:uuid/status', correctIsAuth, requireCorrectAdmin, async (request, response) => {
  await manageCorrectUsersController.setActive(request, response)
})

//create correct seller by admin
correctAdminRouter.post('/seller', correctIsAuth, async (request, response) => {
  await createCorrectSellerController.handle(request, response)
})

correctAdminRouter.post('/login', async (request, response) => {
  await authAdminController.handle(request, response)
})

correctAdminRouter.get("/admin/profile", correctIsAuth, async (request, response) => {
  await findCorrectAdminController.handle(request, response)
})

//correct admin accounts
correctAdminRouter.get("/admin/account", correctIsAuth, async (request, response) => {
  await getCorrectAdminAccount.handle(request, response)
})

// list partners
correctAdminRouter.get("/admin/partners", correctIsAuth, async (request, response) => {
  await listPartnerController.handle(request, response)
})

// list employers
correctAdminRouter.get("/admin/employers", correctIsAuth, async (request, response) => {
  await listEmployerController.handle(request, response)
})

// get employer details
correctAdminRouter.get("/admin/employers/:id", correctIsAuth, async (request, response) => {
  await getEmployerDetailsController.handle(request, response)
})

// get business detail
correctAdminRouter.get("/admin/business/:uuid", correctIsAuth, async (request, response) => {
  await getBusinessDetailController.handle(request, response)
})

// list transactions
correctAdminRouter.get("/admin/transactions", correctIsAuth, async (request, response) => {
  await listTransactionsController.handle(request, response)
})

// approve business
correctAdminRouter.patch("/admin/business/:uuid/approve", correctIsAuth, async (request, response) => {
  await approveBusinessController.handle(request, response)
})

// resend access
correctAdminRouter.patch("/admin/business/:uuid/resend-access", correctIsAuth, async (request, response) => {
  await resendAccessController.handle(request, response)
})

// list invoices
correctAdminRouter.get("/admin/invoices", correctIsAuth, requireCorrectAdmin, async (req, res) => {
  await listInvoicesController.handle(req, res)
})

// invoice report: JSON, CSV and PDF read the same saved lines the employer sees
correctAdminRouter.get("/admin/invoices/:uuid", correctIsAuth, requireCorrectAdmin, (req, res) => adminInvoiceReportController.json(req, res))
correctAdminRouter.get("/admin/invoices/:uuid/export.csv", correctIsAuth, requireCorrectAdmin, (req, res) => adminInvoiceReportController.csv(req, res))
correctAdminRouter.get("/admin/invoices/:uuid/export.pdf", correctIsAuth, requireCorrectAdmin, (req, res) => adminInvoiceReportController.pdf(req, res))

// comprovantes de pagamento enviados pela empresa: ver (com link temporário) e recusar com motivo; confirmar = pagar a fatura
correctAdminRouter.get("/admin/invoices/:uuid/proofs", correctIsAuth, requireCorrectAdmin, (req, res) => invoiceProofController.listByAdmin(req, res))
correctAdminRouter.patch("/admin/invoice-proofs/:uuid/reject", correctIsAuth, requireCorrectAdmin, (req, res) => invoiceProofController.rejectByAdmin(req, res))

// lançamentos manuais na conta da Correct (tarifas, impostos e entradas que aconteceram só no banco)
correctAdminRouter.post("/admin/correct-account-entries", correctIsAuth, requireCorrectAdmin, (req, res) => correctAccountEntriesController.create(req, res))
correctAdminRouter.get("/admin/correct-account-entries", correctIsAuth, requireCorrectAdmin, (req, res) => correctAccountEntriesController.list(req, res))

// conferência diária de caixa: o financeiro digita o saldo do banco; o sistema compara com o esperado
correctAdminRouter.post("/admin/cash-reconciliations", correctIsAuth, requireCorrectAdmin, (req, res) => cashReconciliationController.create(req, res))
correctAdminRouter.get("/admin/cash-reconciliations", correctIsAuth, requireCorrectAdmin, (req, res) => cashReconciliationController.list(req, res))
correctAdminRouter.post("/admin/cash-reconciliations/:uuid/explain", correctIsAuth, requireCorrectAdmin, (req, res) => cashReconciliationController.explain(req, res))

// saques da carteira Correct (pedido feito no app; o financeiro paga o Pix por fora e marca como pago aqui)
correctAdminRouter.get("/admin/withdrawals", correctIsAuth, requireCorrectAdmin, (req, res) => withdrawalsController.adminList(req, res))
correctAdminRouter.post("/admin/withdrawals/:uuid/pay", correctIsAuth, requireCorrectAdmin, receiveWithdrawalProofFile, (req, res) => withdrawalsController.pay(req, res))
correctAdminRouter.post("/admin/withdrawals/:uuid/reject", correctIsAuth, requireCorrectAdmin, (req, res) => withdrawalsController.reject(req, res))

// crédito manual na carteira Correct de um usuário (só admin Correct; acima do teto precisa de outro admin)
correctAdminRouter.post("/admin/manual-credits", correctIsAuth, requireCorrectAdmin, (req, res) => manualCreditsController.create(req, res))
correctAdminRouter.get("/admin/manual-credits/report", correctIsAuth, requireCorrectAdmin, (req, res) => manualCreditsController.report(req, res))
correctAdminRouter.get("/admin/manual-credits", correctIsAuth, requireCorrectAdmin, (req, res) => manualCreditsController.list(req, res))
correctAdminRouter.post("/admin/manual-credits/:uuid/approve", correctIsAuth, requireCorrectAdmin, (req, res) => manualCreditsController.approve(req, res))
correctAdminRouter.post("/admin/manual-credits/:uuid/reject", correctIsAuth, requireCorrectAdmin, (req, res) => manualCreditsController.reject(req, res))

// pay invoice
correctAdminRouter.patch("/admin/invoices/:uuid/pay", correctIsAuth, requireCorrectAdmin, async (req, res) => {
  await payInvoiceController.handle(req, res)
})

// invoice due date: adjust one invoice, or set the company's default term (days after cycle close) for the next invoices
correctAdminRouter.patch("/admin/invoices/:uuid/due-date", correctIsAuth, requireCorrectAdmin, (req, res) => invoiceDueDateController.setInvoiceDueDate(req, res))
correctAdminRouter.patch("/admin/companies/:uuid/invoice-due-days", correctIsAuth, requireCorrectAdmin, (req, res) => invoiceDueDateController.setCompanyDueDays(req, res))

// suspend / release the company's NEW post-paid purchases (e.g. overdue invoice); balances, limits and past purchases are untouched
correctAdminRouter.patch("/admin/companies/:uuid/postpaid-suspension", correctIsAuth, requireCorrectAdmin, (req, res) => invoiceAlertController.setPostpaidSuspension(req, res))

// update partner fees
correctAdminRouter.patch("/admin/partners/:uuid/fees", correctIsAuth, async (request, response) => {
  await updatePartnerTaxesController.handle(request, response)
})

// dashboard stats
correctAdminRouter.get("/admin/dashboard/stats", correctIsAuth, async (request, response) => {
  await getDashboardStatsController.handle(request, response)
})


// mark contract signed
correctAdminRouter.patch("/admin/business/:uuid/contract-signed", correctIsAuth, async (request, response) => {
  await markContractSignedController.handle(request, response)
})

// manual payment
correctAdminRouter.patch("/admin/business/:uuid/manual-payment", correctIsAuth, async (request, response) => {
  await manualPaymentController.handle(request, response)
})


// generate contract pdf
correctAdminRouter.get("/admin/business/:uuid/contract-pdf", correctIsAuth, async (request, response) => {
  await generateContractPdfController.handle(request, response)
})


// list mass registrations
correctAdminRouter.get("/admin/mass-registrations", correctIsAuth, async (request, response) => {
  await listMassRegistrationsController.handle(request, response)
})

// process mass registration
correctAdminRouter.post("/admin/mass-registrations/:uuid/process", correctIsAuth, async (request, response) => {
  await processMassRegistrationController.handle(request, response)
})


// download mass registration
correctAdminRouter.get("/admin/mass-registrations/:uuid/download", correctIsAuth, async (request, response) => {
  await downloadMassRegistrationController.handle(request, response)
})

// update mass registration file
correctAdminRouter.put("/admin/mass-registrations/:uuid", correctIsAuth, upload.single("file"), async (request, response) => {
  await updateMassRegistrationController.handle(request, response)
})

export { correctAdminRouter }
