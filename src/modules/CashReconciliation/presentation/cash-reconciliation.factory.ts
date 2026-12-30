import { AxiosSlackProvider } from '../../../infra/providers/SlackProvider/implementations/axios-slack.provider';
import { CashReconciliationPrismaRepository } from '../infra/cash-reconciliation.prisma.repository';
import { CashReconciliationUsecases } from '../application/cash-reconciliation.usecases';
import { CashReconciliationController } from './cash-reconciliation.controller';

export const cashReconciliationController = new CashReconciliationController(new CashReconciliationUsecases(new CashReconciliationPrismaRepository(), new AxiosSlackProvider()));
