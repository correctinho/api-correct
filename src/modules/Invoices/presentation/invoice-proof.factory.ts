import { CloudflareR2Storage } from '../../../infra/providers/storage/implementations/cloudflare-r2/cloudflare-r2.storage';
import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { MailProviderSelector } from '../../../infra/providers/MailProvider/MailProviderSelector';
import { InvoiceProofsPrismaRepository } from '../infra/databases/prisma/repositories/invoice-proofs.prisma.repository';
import { UploadInvoiceProofUsecase } from '../application/usecases/upload-invoice-proof.usecase';
import { ListInvoiceProofsUsecase } from '../application/usecases/list-invoice-proofs.usecase';
import { RejectInvoiceProofUsecase } from '../application/usecases/reject-invoice-proof.usecase';
import { InvoiceProofController } from './controllers/invoice-proof.controller';

const repo = new InvoiceProofsPrismaRepository();
const storage = new CloudflareR2Storage();

export const invoiceProofController = new InvoiceProofController(
  new UploadInvoiceProofUsecase(repo, storage, new AxiosSlackProvider()),
  new ListInvoiceProofsUsecase(repo, storage),
  new RejectInvoiceProofUsecase(repo, new MailProviderSelector())
);
