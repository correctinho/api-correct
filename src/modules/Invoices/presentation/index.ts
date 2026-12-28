import { InvoicesPrismaRepository } from '../infra/databases/prisma/repositories/invoices.prisma.repository';
import { GetInvoiceReportUsecase } from '../application/usecases/get-invoice-report.usecase';
import { InvoiceReportController } from './controllers/invoice-report.controller';

// Composition root do relatório da fatura: o mesmo usecase e os mesmos dados servem ao admin da Correct e ao RH.
const getInvoiceReportUsecase = new GetInvoiceReportUsecase(new InvoicesPrismaRepository());

export const adminInvoiceReportController = new InvoiceReportController(getInvoiceReportUsecase, 'admin');
export const companyInvoiceReportController = new InvoiceReportController(getInvoiceReportUsecase, 'company');
