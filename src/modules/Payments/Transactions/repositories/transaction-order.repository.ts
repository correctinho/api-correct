import { CorrectAccountEventType } from '@prisma/client';
import RepositoryInterface from '../../../../@shared/domain/repository/repository-interface';
import { Uuid } from '../../../../@shared/ValueObjects/uuid.vo';
import { CalculateSplitPrePaidOutput } from '../../../../paymentSplit/prePaidSplit';
import { AppUserItemEntity } from '../../../AppUser/AppUserManagement/entities/app-user-item.entity';
import { BusinessAccountEntity } from '../../Accounts/entities/business-account.entity';
import { PartnerCreditEntity } from '../../Accounts/entities/partner-credit.entity';
import { OfflineTokenEntity } from '../../OfflineTokens/entities/offline-token.entity';
import { IOfflineTokenHistoryRepository } from '../../OfflineTokens/repositories/offline-tokens-history.repository';
import { IOfflineTokenRepository } from '../../OfflineTokens/repositories/offline-tokens.repository';
import { TransactionEntity } from '../entities/transaction-order.entity';

export type ProcessPaymentByBusinessParams = {
  transaction: TransactionEntity;
  payerAccount: BusinessAccountEntity;
  payerCredits: PartnerCreditEntity[];
  sellerBusinessInfoId: string;
};

export type ProcessPaymentByBusinessResult = {
  amountPaidFromCredits: number;
  amountPaidFromLiquidBalance: number;
  payerFinalLiquidBalance: number;
};

export type ProcessAppUserPixCreditPaymentResult = {
  success: boolean;
  finalCreditedUserItemBalance: number;
};

export interface ExecuteTeiTransferDTO {
  payerUserItemUuid: string; // UUID do UserItem (saldo) do pagador
  payeeUserItemUuid: string; // UUID do UserItem (saldo) do recebedor
  amount: number;            // Valor em centavos
  transactionData: {         // Dados para o histórico
    payerUserInfoUuid: string;
    payeeUserInfoUuid: string;
    description?: string;
  }
}

export type ApprovedTransactionWithUserOutput = {
  net_price: number;
  UserItem?: {
    UserInfo?: {
      full_name: string;
      document: string;
      Employee?: {
        company_internal_code: string | null;
      }[];
    } | null;
  } | null;
};

export type BenefitGroupSnapshot = {
  uuid: string;
  value: number; // Limite configurado para o grupo
};

export type ActiveUserItemSnapshot = {
  uuid: string;
  balance: number; // Saldo atual do usuário antes da virada
};

export type RolloverTransactionData = {
  userItemUuid: string;
  groupValue: number; // Limite do grupo: só vale se o colaborador ainda não tem limite próprio definido
};
export type PartnerSalesPaginatedResult = {
  data: {
    uuid: string;
    amount: number;
    status: string;
    created_at: string;
  paid_at: string | null;
    payerName: string | null;
    operatorName: string | null;
  }[];
  totalCount: number;
  totalPages: number;
};

export interface ITransactionOrderRepository extends RepositoryInterface<TransactionEntity> {
  savePOSTransaction(entity: TransactionEntity): Promise<TransactionEntity>;
  processSplitPrePaidPayment(
    transactionEntity: TransactionEntity,
    splitOutput: CalculateSplitPrePaidOutput,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }>;
  findCorrectAccount(): Promise<any>;
  findBusinessAccountByBusinessInfoId(id: string): Promise<any>;
  generateTransactionReceiptDetails(transactionId: string): Promise<any>;
  processSplitPrePaidPaymentTest(
    transactionEntity: TransactionEntity,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }>;
  processSplitPostPaidPayment(
    transactionEntity: TransactionEntity,
    userInfoUuid: Uuid // <<< Parâmetro adicionado
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }>;
  processPaymentByBusiness(
    params: ProcessPaymentByBusinessParams
  ): Promise<ProcessPaymentByBusinessResult>;
  createPendingCashIn(
    userId: Uuid,
    userItem: Uuid,
    amountInCents: number
  ): Promise<TransactionEntity>;
  updateTxId(transactionId: Uuid, txid: string): Promise<void>;
  findByProviderTxId(providerTxId: string): Promise<TransactionEntity | null>;
  processAppUserPixCreditPayment(
    transactionEntity: TransactionEntity,
    amountReceivedInCents: number,
  ): Promise<ProcessAppUserPixCreditPaymentResult>;
  processOfflineTokenPayment(
    transactionEntity: TransactionEntity,
    offlineTokenEntity: OfflineTokenEntity, // Recebe a entidade do token
    userInfoUuid: Uuid,
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }>;
  upsert(entity: TransactionEntity): Promise<void>;
  cancelTransaction(transactionUuid: Uuid): Promise<void>;
  executeTeiTransfer(data: ExecuteTeiTransferDTO): Promise<void>;
  findApprovedByItemAndPeriod(
    businessInfoUuid: string,
    itemUuid: string,
    startDate: string, // Alterado para string devido ao seu DB
    endDate: string    // Alterado para string devido ao seu DB
  ): Promise<ApprovedTransactionWithUserOutput[]>;
  findGroupsByEmployerItemDetails(
    employerItemDetailsUuid: string
  ): Promise<BenefitGroupSnapshot[]>;

  findActiveUserItemsByGroup(
    groupUuid: string
  ): Promise<ActiveUserItemSnapshot[]>;

  executeRolloverTransaction(
    updates: RolloverTransactionData[]
  ): Promise<number>; // Retorna o total de colaboradores atualizados
  
  findPartnerSalesPaginated(
    businessInfoUuid: string,
    page: number,
    limit: number
  ): Promise<PartnerSalesPaginatedResult>;

  refundPartnerSale(
    transactionEntity: TransactionEntity,
    reason: string
  ): Promise<{ success: boolean; netRefundedToUser: number }>;

  registerPlatformRevenue(
    amountInCents: number,
    eventType: CorrectAccountEventType,
    transactionUuid: string
  ): Promise<void>;

  cancelAbandonedPOSTransactions(cutoffDate: string): Promise<number>;

  findStatusById(
    id: string
  ): Promise<{ status: string; favored_business_info_uuid: string | null } | null>;
}
