import { Uuid } from '../../../../../@shared/ValueObjects/uuid.vo';
import {
  TransactionEntity,
  TransactionProps,
} from '../../entities/transaction-order.entity';
import {
  ActiveUserItemSnapshot,
  ApprovedTransactionWithUserOutput,
  BenefitGroupSnapshot,
  ExecuteTeiTransferDTO,
  ITransactionOrderRepository,
  PartnerSalesPaginatedResult,
  ProcessAppUserPixCreditPaymentResult,
  ProcessPaymentByBusinessParams,
  ProcessPaymentByBusinessResult,
  RolloverTransactionData,
} from '../transaction-order.repository';
import {
  BusinessAccountEventType,
  CorrectAccountEventType,
  OfflineTokenHistoryEventType,
  OfflineTokenStatus,
  TransactionStatus,
  TransactionType,
  UserItemEventType,
} from '@prisma/client';
import { CalculateSplitPrePaidOutput } from '../../../../../paymentSplit/prePaidSplit';
import { CustomError } from '../../../../../errors/custom.error';
import {
  calculateB2BCycleSettlementDateAsDate,
  calculatePostPaidCycleSettlementDateAsDate,
  calculatePrePaidCycleSettlementDateAsDate,
  newDateF,
} from '../../../../../utils/date';
import { claimPendingTransaction, debitUserItemGuarded } from '../../../../../infra/databases/money-guards';
import { findInvoiceLineForSale, refundInvoicedSaleToCorrectWallet } from '../../../../../infra/databases/employer-invoice';
import { prismaClient } from '../../../../../infra/databases/prisma.config';
import { OfflineTokenEntity } from '../../../OfflineTokens/entities/offline-token.entity';

export class TransactionOrderPrismaRepository
  implements ITransactionOrderRepository {
  async upsert(entity: TransactionEntity): Promise<void> {
    // 1. Obtém os dados formatados da entidade via toJSON()
    const data = entity.toJSON();

    const now = new Date().toISOString();

    // 2. Chamada do Prisma Upsert
    await prismaClient.transactions.upsert({
      where: {
        uuid: data.uuid, // Chave de busca obtida do JSON
      },
      create: {
        uuid: data.uuid,
        // Chaves Estrangeiras
        subscription_uuid: data.subscription_uuid,
        user_item_uuid: data.user_item_uuid,
        favored_user_uuid: data.favored_user_uuid,
        favored_business_info_uuid: data.favored_business_info_uuid,
        payer_business_info_uuid: data.payer_business_info_uuid,
        favored_partner_user_uuid: data.favored_partner_user_uuid,

        // Valores Monetários e Porcentagens (Já formatados no JSON)
        original_price: data.original_price,
        net_price: data.net_price,
        fee_percentage: data.fee_percentage ?? 0,
        fee_amount: data.fee_amount ?? 0,
        platform_net_fee_amount: data.platform_net_fee_amount ?? 0,
        partner_credit_amount: data.partner_credit_amount,
        cashback: data.cashback,
        discount_percentage: data.discount_percentage,

        // Campos Padrão
        description: data.description,
        status: data.status,
        transaction_type: data.transaction_type,
        provider_tx_id: data.provider_tx_id,
        pix_e2e_id: data.pix_e2e_id,
        used_offline_token_code: data.used_offline_token_code,

        // Datas
        paid_at: data.paid_at,
        created_at: data.created_at, // Usa a data do JSON da entidade
        updated_at: now, // Define a primeira data de atualização
      },
      // --- SE FOR ATUALIZAR (Mapear tudo do JSON, EXCETO uuid e created_at) ---
      update: {
        // Chaves Estrangeiras
        subscription_uuid: data.subscription_uuid,
        user_item_uuid: data.user_item_uuid,
        favored_user_uuid: data.favored_user_uuid,
        favored_business_info_uuid: data.favored_business_info_uuid,
        payer_business_info_uuid: data.payer_business_info_uuid,
        favored_partner_user_uuid: data.favored_partner_user_uuid,

        // Valores
        original_price: data.original_price,
        net_price: data.net_price,
        fee_percentage: data.fee_percentage ?? 0,
        fee_amount: data.fee_amount ?? 0,
        platform_net_fee_amount: data.platform_net_fee_amount ?? 0,
        partner_credit_amount: data.partner_credit_amount,
        cashback: data.cashback,
        discount_percentage: data.discount_percentage,

        // Campos Padrão
        description: data.description,
        status: data.status,
        transaction_type: data.transaction_type,
        provider_tx_id: data.provider_tx_id,
        pix_e2e_id: data.pix_e2e_id,
        used_offline_token_code: data.used_offline_token_code,

        // Datas
        paid_at: data.paid_at,
        // created_at: NÃO ATUALIZAR
        updated_at: now, // Força nova data de atualização
      },
    });
  }
  async saveSubscriptionPaymentTransaction(
    entity: TransactionEntity
  ): Promise<void> {
    throw new Error('Method not implemented.');
  }
  async processOfflineTokenPayment(
    transactionEntity: TransactionEntity,
    offlineTokenEntity: OfflineTokenEntity,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }> {
    const dataToSave = transactionEntity.toJSON();
    const debitedUserItemId = dataToSave.user_item_uuid; // UUID do benefício que está sendo debitado
    const transactionId = dataToSave.uuid;
    const favoredBusinessInfoId = dataToSave.favored_business_info_uuid;
    const totalAmountToDecrement = dataToSave.net_price; // Valor total gasto pelo usuário
    const netAmountToCreditBusiness = dataToSave.partner_credit_amount;
    const netAmountToCreditPlatform = dataToSave.platform_net_fee_amount;
    const cashbackAmountToCreditUser = dataToSave.cashback; // Valor do cashback a ser creditado
    // Dados do OfflineToken que serão atualizados/usados
    const offlineTokenUuid = offlineTokenEntity.uuid.uuid;
    const offlineTokenCode = offlineTokenEntity.token_code;

    const result = await prismaClient.$transaction(async (tx) => {
      // 0. CRIAR A TRANSAÇÃO NO BANCO DE DADOS PRIMEIRO!
      //    Isso garante que o 'transactionId' (UUID da transação) exista no DB antes de ser referenciado.
      await tx.transactions.create({
        data: {
          uuid: dataToSave.uuid, // O UUID da sua entidade dataToSave
          user_item_uuid: debitedUserItemId, // O item que foi debitado
          favored_business_info_uuid: favoredBusinessInfoId, // O negócio que recebeu o pagamento
          original_price: dataToSave.original_price,
          discount_percentage: dataToSave.discount_percentage,
          net_price: dataToSave.net_price,
          fee_percentage: dataToSave.fee_percentage,
          fee_amount: dataToSave.fee_amount,
          partner_credit_amount: dataToSave.partner_credit_amount,
          platform_net_fee_amount: dataToSave.platform_net_fee_amount,
          cashback: dataToSave.cashback,
          description: dataToSave.description,
          status: dataToSave.status, // Inicialmente 'pending', será atualizado para 'success' depois
          transaction_type: dataToSave.transaction_type,
          used_offline_token_code: dataToSave.used_offline_token_code, // Código do token offline usado
          created_at: newDateF(new Date()),
        },
      });
      // 1. Buscar UserItem DEBITADO e verificar saldo atomicamente
      const debitedUserItem = await tx.userItem.findUnique({
        where: { uuid: debitedUserItemId },
        select: { balance: true, user_info_uuid: true },
      });
      if (!debitedUserItem) {
        throw new CustomError(
          `Debited UserItem with UUID ${debitedUserItemId} not found.`,
          404
        );
      }
      if (debitedUserItem.user_info_uuid !== userInfoUuid.uuid) {
        throw new CustomError(
          `Debited UserItem ${debitedUserItemId} does not belong to user ${userInfoUuid.uuid}.`,
          409
        );
      }
      const debitedUserItemBalanceAfter = await debitUserItemGuarded(
        tx,
        debitedUserItemId,
        totalAmountToDecrement,
        `Insufficient balance in UserItem ${debitedUserItemId}. Required: ${totalAmountToDecrement}`
      );
      const debitedUserItemBalanceBefore =
        debitedUserItemBalanceAfter + totalAmountToDecrement;

      // 2. Buscar UserItem "Correct" para o cashback
      const correctUserItem = await tx.userItem.findFirst({
        where: {
          user_info_uuid: userInfoUuid.uuid,
          item_name: 'Correct',
        },
        select: { uuid: true, balance: true },
      });
      if (!correctUserItem) {
        throw new CustomError(
          `User ${userInfoUuid.uuid} does not have a 'Correct' UserItem to receive cashback.`,
          404
        );
      }
      const correctUserItemId = correctUserItem.uuid;

      let correctItemBalanceBeforeCashback: number;
      let correctItemBalanceAfterCashback: number;

      // Verificamos se ele pagou e recebeu cashback na MESMA carteira
      if (debitedUserItemId === correctUserItemId) {
        // Se for a mesma, o "saldo antes do cashback" é o saldo que sobrou APÓS o pagamento!
        correctItemBalanceBeforeCashback = debitedUserItemBalanceAfter;
      } else {
        // Se for uma carteira diferente (Ex: pagou com VR, recebeu na Correct), o saldo não foi tocado ainda.
        correctItemBalanceBeforeCashback = correctUserItem.balance;
      }

      // O saldo final é calculado em cima da variável correta
      correctItemBalanceAfterCashback = correctItemBalanceBeforeCashback + cashbackAmountToCreditUser;

      // 3. Buscar BusinessAccount do Parceiro
      const currentBusinessAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: favoredBusinessInfoId },
        select: { uuid: true, balance: true },
      });
      if (!currentBusinessAccount) {
        throw new CustomError(
          `BusinessAccount associated with BusinessInfo ${favoredBusinessInfoId} not found.`,
          404
        );
      }
      const businessAccountId = currentBusinessAccount.uuid;
      let businessBalanceBefore = currentBusinessAccount.balance;
      let businessBalanceAfter =
        businessBalanceBefore + netAmountToCreditBusiness;

      // 4. Buscar CorrectAccount da Plataforma
      const currentCorrectAccount = await tx.correctAccount.findFirst({
        select: { uuid: true, balance: true },
      });
      if (!currentCorrectAccount) {
        throw new CustomError(
          `CorrectAccount not found. System configuration error.`,
          500
        );
      }
      const correctAccountId = currentCorrectAccount.uuid;
      let correctBalanceBefore = currentCorrectAccount.balance;
      let correctBalanceAfter =
        correctBalanceBefore + netAmountToCreditPlatform;

      // --- Executar Atualizações ---

      // 6. Creditar BusinessAccount do Parceiro
      const businessRow = await tx.businessAccount.update({
        where: { uuid: businessAccountId },
        data: {
          balance: { increment: netAmountToCreditBusiness },
          updated_at: newDateF(new Date()),
        },
      });
      businessBalanceAfter = businessRow.balance;
      businessBalanceBefore = businessRow.balance - netAmountToCreditBusiness;

      // 7. Creditar CorrectAccount da Plataforma
      const platformRow = await tx.correctAccount.update({
        where: { uuid: correctAccountId },
        data: {
          balance: { increment: netAmountToCreditPlatform },
          updated_at: newDateF(new Date()),
        },
      });
      correctBalanceAfter = platformRow.balance;
      correctBalanceBefore = platformRow.balance - netAmountToCreditPlatform;

      // 8. Creditar CASHBACK no UserItem "Correct" do Usuário
      const cashbackRow = await tx.userItem.update({
        where: { uuid: correctUserItemId },
        data: {
          balance: { increment: cashbackAmountToCreditUser },
          updated_at: newDateF(new Date()),
        },
      });
      correctItemBalanceAfterCashback = cashbackRow.balance;
      correctItemBalanceBeforeCashback = cashbackRow.balance - cashbackAmountToCreditUser;

      // NOVO: 9. Atualizar o OfflineToken para CONSUMED e last_used_at/last_accessed_at
      const tokenClaimed = await tx.offlineToken.updateMany({
        where: { uuid: offlineTokenUuid, status: OfflineTokenStatus.ACTIVE },
        data: {
          status: OfflineTokenStatus.CONSUMED,
          last_used_at: new Date(),
          last_accessed_at: new Date(),
          updated_at: new Date(),
        },
      });
      if (tokenClaimed.count === 0) {
        throw new CustomError('Offline token já utilizado ou não está mais ativo.', 409);
      }
      // NOVO: 10. Criar registro no OfflineTokenHistory
      await tx.offlineTokenHistory.create({
        data: {
          original_token_uuid: offlineTokenUuid,
          token_code: offlineTokenCode,
          user_info_uuid: userInfoUuid.uuid,
          user_item_uuid: debitedUserItemId, // O UserItem associado ao uso do token
          event_type:
            OfflineTokenHistoryEventType.USED_IN_TRANSACTION, // Ou CONSUMED, dependendo da sua preferência
          event_description: `Token used for transaction ${transactionId}.`,
          related_transaction_uuid: transactionId,
          event_at: new Date(),
          snapshot_expires_at: offlineTokenEntity.expires_at, // Captura o estado no momento
          snapshot_status: OfflineTokenStatus.CONSUMED, // O status APÓS o uso
        },
      });

      // --- Criação dos Registros de Histórico das Contas ---

      // 11. Histórico GASTO UserItem DEBITADO
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: debitedUserItemId,
          event_type: 'ITEM_SPENT', // Substitua pelo seu enum UserItemEventType.ITEM_SPENT
          amount: -totalAmountToDecrement,
          balance_before: debitedUserItemBalanceBefore,
          balance_after: debitedUserItemBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 12. Histórico CASHBACK UserItem "Correct"
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: correctUserItemId,
          event_type: 'CASHBACK_RECEIVED', // Substitua pelo seu enum UserItemEventType.CASHBACK_RECEIVED
          amount: cashbackAmountToCreditUser,
          balance_before: correctItemBalanceBeforeCashback,
          balance_after: correctItemBalanceAfterCashback,
          related_transaction_uuid: transactionId,
        },
      });
      // 13. Histórico BusinessAccount do Parceiro
      await tx.businessAccountHistory.create({
        data: {
          business_account_uuid: businessAccountId,
          event_type: 'PAYMENT_RECEIVED', // Substitua pelo seu enum BusinessAccountEventType.PAYMENT_RECEIVED
          amount: netAmountToCreditBusiness,
          balance_before: businessBalanceBefore,
          balance_after: businessBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 14. Histórico CorrectAccount da Plataforma
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correctAccountId,
          event_type: 'PLATFORM_FEE_COLLECTED', // Substitua pelo seu enum CorrectAccountEventType.PLATFORM_FEE_COLLECTED
          amount: netAmountToCreditPlatform,
          balance_before: correctBalanceBefore,
          balance_after: correctBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 15. Atualizar Status da Transação Original para "success"
      await tx.transactions.update({
        where: { uuid: transactionId },
        data: {
          status: 'success', // Seu TransactionStatus.SUCCESS
          user_item_uuid: debitedUserItemId,
          paid_at: newDateF(new Date()),
          updated_at: newDateF(new Date()),
        },
      });
      // 16. Retorno
      return {
        success: true,
        finalDebitedUserItemBalance: debitedUserItemBalanceAfter,
        user_cashback_amount: cashbackAmountToCreditUser,
      };
    });

    return result;
  }

  async processAppUserPixCreditPayment(
    transactionEntity: TransactionEntity, // <--- Recebe a TransactionEntity
    amountReceivedInCents: number
  ): Promise<ProcessAppUserPixCreditPaymentResult> {
    const transactionUuidString = transactionEntity.uuid.uuid;
    // Re-buscar a transação para garantir que estamos trabalhando com os dados mais recentes
    // ou se quiser otimizar, pode assumir que a transactionEntity está atualizada
    // e apenas usar seu `uuid` para o `update` no final.
    // Para maior segurança, vamos buscar novamente.
    const result = await prismaClient.$transaction(async (tx) => {
      const dbTransaction = await tx.transactions.findUnique({
        where: { uuid: transactionUuidString },
        select: {
          uuid: true,
          user_item_uuid: true,
          net_price: true,
          status: true,
        },
      });

      if (!dbTransaction) {
        // Caso a transação tenha sido deletada entre a busca no usecase e aqui
        throw new CustomError(
          `Transaction with UUID ${transactionUuidString} not found during PIX credit processing.`,
          404
        );
      }
      if (dbTransaction.status !== TransactionStatus.pending) {
        throw new CustomError(
          `Transaction ${transactionUuidString} is not in 'pending' status (${dbTransaction.status}). Cannot process AppUser PIX credit.`,
          409
        );
      }

      if (dbTransaction.net_price !== amountReceivedInCents) {
        throw new CustomError(
          `Mismatched amount for transaction ${transactionUuidString}. Expected: ${dbTransaction.net_price}, Received: ${amountReceivedInCents}.`,
          409
        );
      }

      // Reivindica a cobrança de forma atômica: só quem ainda a encontra pendente credita.
      // Reenvios simultâneos do aviso do banco perdem aqui e nada é creditado em dobro.
      const claimed = await tx.transactions.updateMany({
        where: { uuid: transactionUuidString, status: TransactionStatus.pending },
        data: {
          status: transactionEntity.status,
          paid_at: transactionEntity.paid_at,
          pix_e2e_id: transactionEntity.pix_e2e_id,
          updated_at: transactionEntity.updated_at,
        },
      });
      if (claimed.count === 0) {
        throw new CustomError(
          `Transaction ${transactionUuidString} was already processed (not pending).`,
          409
        );
      }

      const creditedUserItemUuid = dbTransaction.user_item_uuid; // Use o da transação do DB
      if (!creditedUserItemUuid) {
        throw new CustomError(
          `Transaction ${transactionUuidString} does not have a user_item_uuid for credit.`,
          500
        );
      }

      const creditedUserItem = await tx.userItem.findUnique({
        where: { uuid: creditedUserItemUuid },
        select: { uuid: true, balance: true },
      });

      if (!creditedUserItem) {
        throw new CustomError(
          `Credited AppUser UserItem with UUID ${creditedUserItemUuid} not found for transaction ${transactionUuidString}.`,
          404
        );
      }

      const creditedItemBalanceBefore = creditedUserItem.balance;
      const creditedItemBalanceAfter =
        creditedItemBalanceBefore + amountReceivedInCents;

      // --- Executar Atualizações Atômicas ---
      // 1. Creditar o saldo no UserItem do AppUser
      await tx.userItem.update({
        where: { uuid: creditedUserItemUuid },
        data: {
          balance: { increment: amountReceivedInCents },
          updated_at: newDateF(new Date()),
        },
      });
      // 2. Registrar no Histórico do UserItem do AppUser
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: creditedUserItemUuid,
          event_type: UserItemEventType.PIX_RECEIVED,
          amount: amountReceivedInCents,
          balance_before: creditedItemBalanceBefore,
          balance_after: creditedItemBalanceAfter,
          related_transaction_uuid: transactionUuidString,
        },
      });

      // 3. A transação já foi atualizada na reivindicação acima.
      return {
        success: true,
        finalCreditedUserItemBalance: creditedItemBalanceAfter,
      };
    });
    return result;
  }

  async findByProviderTxId(
    providerTxId: string
  ): Promise<TransactionEntity | null> {
    const transactionPix = await prismaClient.transactions.findFirst({
      where: {
        provider_tx_id: providerTxId,
      },
    });

    if (!transactionPix) {
      return null;
    }

    const transactionProps: TransactionProps = {
      uuid: new Uuid(transactionPix.uuid),
      user_item_uuid: transactionPix.user_item_uuid
        ? new Uuid(transactionPix.user_item_uuid)
        : null,
      favored_user_uuid: transactionPix.favored_user_uuid
        ? new Uuid(transactionPix.favored_user_uuid)
        : null,
      favored_business_info_uuid:
        transactionPix.favored_business_info_uuid
          ? new Uuid(transactionPix.favored_business_info_uuid)
          : null,
      original_price: transactionPix.original_price,
      discount_percentage: transactionPix.discount_percentage,
      net_price: transactionPix.net_price,
      fee_percentage: transactionPix.fee_percentage,
      fee_amount: transactionPix.fee_amount,
      partner_credit_amount: transactionPix.partner_credit_amount,
      cashback: transactionPix.cashback,
      description: transactionPix.description,
      status: transactionPix.status,
      transaction_type: transactionPix.transaction_type,
      favored_partner_user_uuid: transactionPix.favored_partner_user_uuid
        ? new Uuid(transactionPix.favored_partner_user_uuid)
        : null,
      paid_at: transactionPix.paid_at,
      provider_tx_id: transactionPix.provider_tx_id,
      pix_e2e_id: transactionPix.pix_e2e_id,
      payer_business_info_uuid: transactionPix.payer_business_info_uuid ? new Uuid(transactionPix.payer_business_info_uuid) : null,
      subscription_uuid: transactionPix.subscription_uuid ? new Uuid(transactionPix.subscription_uuid) : null,
      created_at: transactionPix.created_at,
      updated_at: transactionPix.updated_at,
    };

    // 3. Usa o método estático 'hydrate' para reconstruir a entidade completa.
    //    Isso garante que o objeto retornado seja uma instância de classe real.
    return TransactionEntity.hydrate(transactionProps);
  }
  async createPendingCashIn(
    userId: Uuid,
    userItem: Uuid,
    amountInCents: number
  ): Promise<TransactionEntity> {
    const transactionData = await prismaClient.transactions.create({
      data: {
        // Geramos um novo UUID para a nossa transação
        uuid: new Uuid().uuid,
        favored_user_uuid: userId.uuid,
        user_item_uuid: userItem.uuid,
        original_price: amountInCents,
        net_price: amountInCents,
        partner_credit_amount: 0, // Não se aplica a cash-in
        status: TransactionStatus.pending,
        transaction_type: TransactionType.CASH_IN_PIX_USER,
        created_at: newDateF(new Date()),
      },
    });

    // Hidratamos o resultado para retornar a entidade completa, como nos outros métodos
    const transactionProps: TransactionProps = {
      uuid: new Uuid(transactionData.uuid),
      user_item_uuid: transactionData.user_item_uuid
        ? new Uuid(transactionData.user_item_uuid)
        : null,
      favored_user_uuid: transactionData.favored_user_uuid
        ? new Uuid(transactionData.favored_user_uuid)
        : null,
      favored_business_info_uuid:
        transactionData.favored_business_info_uuid
          ? new Uuid(transactionData.favored_business_info_uuid)
          : null,
      original_price: transactionData.original_price,
      discount_percentage: transactionData.discount_percentage,
      net_price: transactionData.net_price,
      fee_percentage: transactionData.fee_percentage,
      fee_amount: transactionData.fee_amount,
      partner_credit_amount: transactionData.partner_credit_amount,
      cashback: transactionData.cashback,
      description: transactionData.description,
      status: transactionData.status,
      transaction_type: transactionData.transaction_type,
      favored_partner_user_uuid: transactionData.favored_partner_user_uuid
        ? new Uuid(transactionData.favored_partner_user_uuid)
        : null,
      paid_at: transactionData.paid_at,
      created_at: transactionData.created_at,
      updated_at: transactionData.updated_at,
    };

    return TransactionEntity.hydrate(transactionProps);
  }

  async updateTxId(transactionId: Uuid, txid: string): Promise<void> {
    await prismaClient.transactions.update({
      where: {
        uuid: transactionId.uuid,
      },
      data: {
        provider_tx_id: txid,
        updated_at: newDateF(new Date()),
      },
    });
  }
  async generateTransactionReceiptDetails(
    transactionId: string
  ): Promise<any> {
    const transaction = await prismaClient.transactions.findUnique({
      where: {
        uuid: transactionId,
      },
      include: {
        UserInfo: {
          select: {
            full_name: true,
          },
        },
        BusinessInfo: {
          select: {
            fantasy_name: true,
          },
        },
      },
    });

    if (!transaction) return null;

    return {
      uuid: new Uuid(transaction.uuid),
      user_item_uuid: transaction.user_item_uuid
        ? new Uuid(transaction.user_item_uuid)
        : null,
      favored_user_uuid: transaction.favored_user_uuid
        ? new Uuid(transaction.favored_user_uuid)
        : null,
      favored_business_info_uuid: transaction.favored_business_info_uuid
        ? new Uuid(transaction.favored_business_info_uuid)
        : null,
      original_price: transaction.original_price,
      fee_amount: transaction.fee_amount,
      cashback: transaction.cashback,
      description: transaction.description,
      status: transaction.status,
      transaction_type: transaction.transaction_type,
      created_at: transaction.created_at,
      updated_at: transaction.updated_at,
    } as TransactionEntity;
  }
  async findBusinessAccountByBusinessInfoId(id: string): Promise<any> {
    const businessAccount = await prismaClient.businessAccount.findFirst({
      where: {
        business_info_uuid: id,
      },
    });

    return businessAccount;
  }

  async findCorrectAccount(): Promise<any> {
    const correctAccount = await prismaClient.correctAccount.findFirst();
    return correctAccount;
  }

  async processSplitPrePaidPayment(
    transactionEntity: TransactionEntity,
    splitOutput: CalculateSplitPrePaidOutput,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }> {
    // Extrair IDs e valores necessários para clareza
    const debitedUserItemId = transactionEntity.user_item_uuid?.uuid; // UUID do benefício que está sendo debitado
    const transactionId = transactionEntity.uuid.uuid;

    const favoredBusinessInfoId =
      transactionEntity.favored_business_info_uuid?.uuid;
    const totalAmountToDecrement = transactionEntity.net_price; // Valor total gasto pelo usuário
    const netAmountToCreditBusiness = splitOutput.partnerNetAmount;
    const netAmountToCreditPlatform = splitOutput.platformNetAmount;
    const cashbackAmountToCreditUser = splitOutput.userCashbackAmount; // Valor do cashback a ser creditado

    const result = await prismaClient.$transaction(async (tx) => {
      // 1. Buscar UserItem DEBITADO e verificar saldo atomicamente
      const debitedUserItem = await tx.userItem.findUnique({
        where: { uuid: debitedUserItemId },
        select: { balance: true, user_info_uuid: true }, // Buscar saldo e ID do usuário
      });
      if (!debitedUserItem) {
        throw new CustomError(
          `Debited UserItem with UUID ${debitedUserItemId} not found.`,
          404
        );
      }
      // Verificar se o item pertence ao usuário correto (segurança adicional)
      if (debitedUserItem.user_info_uuid !== userInfoUuid.uuid) {
        throw new CustomError(
          `Debited UserItem ${debitedUserItemId} does not belong to user ${userInfoUuid}.`,
          409
        );
      }

      // Verificação atômica do saldo
      if (debitedUserItem.balance < totalAmountToDecrement) {
        throw new CustomError(
          `Insufficient balance in UserItem ${debitedUserItemId}. Required: ${totalAmountToDecrement}, Available: ${debitedUserItem.balance}`,
          403
        );
      }
      const debitedUserItemBalanceBefore = debitedUserItem.balance;
      const debitedUserItemBalanceAfter =
        debitedUserItemBalanceBefore - totalAmountToDecrement;

      // 2. Buscar UserItem "Correct" para o cashback
      const correctUserItem = await tx.userItem.findFirst({
        where: {
          user_info_uuid: userInfoUuid.uuid, // Do mesmo usuário
          item_name: 'Correct', // Com o nome "Correct"
        },
        select: { uuid: true, balance: true },
      });

      if (!correctUserItem) {
        // Importante: O usuário PRECISA ter um item "Correct" para receber cashback
        throw new CustomError(
          `User ${userInfoUuid.uuid} does not have a 'Correct' UserItem to receive cashback.`,
          404
        );
      }
      const correctUserItemId = correctUserItem.uuid;
      const correctItemBalanceBeforeCashback = correctUserItem.balance;
      const correctItemBalanceAfterCashback =
        correctItemBalanceBeforeCashback + cashbackAmountToCreditUser;

      // 3. Buscar saldo atual da BusinessAccount
      const currentBusinessAccount = await tx.businessAccount.findFirst({
        // Usar findFirst pois a relação pode não ser unique no schema (embora devesse ser)
        where: { business_info_uuid: favoredBusinessInfoId }, // Busca pelo ID do BusinessInfo
        select: { uuid: true, balance: true }, // Seleciona o UUID e o saldo
      });
      if (!currentBusinessAccount) {
        // Se a conta da empresa DEVE existir para a transação, lançar erro
        throw new CustomError(
          `BusinessAccount associated with BusinessInfo ${favoredBusinessInfoId} not found.`,
          404
        );
      }
      const businessAccountId = currentBusinessAccount.uuid; // <<< Pega o UUID aqui
      const businessBalanceBefore = currentBusinessAccount.balance;
      const businessBalanceAfter =
        businessBalanceBefore + netAmountToCreditBusiness;

      // 4. Buscar CorrectAccount (assumindo que só existe uma)
      const currentCorrectAccount = await tx.correctAccount.findFirst({
        // findFirst pois não há ID único óbvio para buscar
        select: { uuid: true, balance: true }, // Seleciona o UUID e o saldo
      });
      if (!currentCorrectAccount) {
        // A conta da plataforma DEVE existir
        throw new CustomError(
          `CorrectAccount not found. System configuration error.`,
          500
        );
      }
      const correctAccountId = currentCorrectAccount.uuid; // <<< Pega o UUID aqui
      const correctBalanceBefore = currentCorrectAccount.balance;
      const correctBalanceAfter =
        correctBalanceBefore + netAmountToCreditPlatform;

      // --- Executar Atualizações ---

      // 5. Debitar UserItem DEBITADO
      await tx.userItem.update({
        where: { uuid: debitedUserItemId },
        data: {
          balance: { decrement: totalAmountToDecrement },
          updated_at: transactionEntity.updated_at,
        },
      });

      // 6. Creditar BusinessAccount
      await tx.businessAccount.update({
        where: { uuid: businessAccountId }, // Usa o ID buscado
        data: {
          balance: { increment: netAmountToCreditBusiness },
          updated_at: transactionEntity.updated_at,
        },
      });

      // 7. Creditar CorrectAccount
      await tx.correctAccount.update({
        where: { uuid: correctAccountId }, // Usa o ID buscado
        data: {
          balance: { increment: netAmountToCreditPlatform },
          updated_at: transactionEntity.updated_at,
        },
      });
      // 8. Creditar CASHBACK no UserItem "Correct"
      await tx.userItem.update({
        where: { uuid: correctUserItemId },
        data: {
          balance: { increment: cashbackAmountToCreditUser },
          updated_at: transactionEntity.updated_at,
        },
      });
      // 9. Histórico GASTO UserItem DEBITADO
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: debitedUserItemId,
          event_type: UserItemEventType.ITEM_SPENT,
          amount: -totalAmountToDecrement,
          balance_before: debitedUserItemBalanceBefore,
          balance_after: debitedUserItemBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 10. Histórico CASHBACK UserItem "Correct"
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: correctUserItemId,
          event_type: UserItemEventType.CASHBACK_RECEIVED,
          amount: cashbackAmountToCreditUser,
          balance_before: correctItemBalanceBeforeCashback,
          balance_after: correctItemBalanceAfterCashback,
          related_transaction_uuid: transactionId,
        },
      });

      // 11. Histórico BusinessAccount
      await tx.businessAccountHistory.create({
        data: {
          business_account_uuid: businessAccountId, // Usa o ID buscado
          event_type: BusinessAccountEventType.PAYMENT_RECEIVED,
          amount: netAmountToCreditBusiness,
          balance_before: businessBalanceBefore,
          balance_after: businessBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 12. Histórico CorrectAccount
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correctAccountId, // Usa o ID buscado
          event_type: CorrectAccountEventType.PLATFORM_FEE_COLLECTED,
          amount: netAmountToCreditPlatform,
          balance_before: correctBalanceBefore,
          balance_after: correctBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 13. Atualizar Status da Transação Original
      await tx.transactions.update({
        where: { uuid: transactionId },
        data: {
          status: 'success',
          cashback: cashbackAmountToCreditUser,
          fee_amount: splitOutput.platformGrossAmount,
          user_item_uuid: debitedUserItemId,
          favored_business_info_uuid: favoredBusinessInfoId,
          updated_at: transactionEntity.updated_at,
        },
      });

      // Retornar sucesso e o saldo final do item DEBITADO
      return {
        success: true,
        finalDebitedUserItemBalance: debitedUserItemBalanceAfter,
        user_cashback_amount: cashbackAmountToCreditUser,
      };
    }); // Fim do $transaction

    return {
      success: result.success,
      finalDebitedUserItemBalance: result.finalDebitedUserItemBalance,
      user_cashback_amount: cashbackAmountToCreditUser,
    }; // Retorna o resultado da transação
  }
  async processSplitPrePaidPaymentTest(
    transactionEntity: TransactionEntity,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }> {
    const dataToSave = transactionEntity.toJSON();
    // Extrair IDs e valores necessários para clareza
    const debitedUserItemId = dataToSave.user_item_uuid; // UUID do benefício que está sendo debitado
    const transactionId = dataToSave.uuid;

    const favoredBusinessInfoId = dataToSave.favored_business_info_uuid;
    const totalAmountToDecrement = dataToSave.net_price; // Valor total gasto pelo usuário
    const netAmountToCreditBusiness = dataToSave.partner_credit_amount;
    const netAmountToCreditPlatform = dataToSave.platform_net_fee_amount;
    const cashbackAmountToCreditUser = dataToSave.cashback; // Valor do cashback a ser creditado
    const result = await prismaClient.$transaction(async (tx) => {
      // 1. Buscar UserItem DEBITADO e verificar saldo atomicamente
      const debitedUserItem = await tx.userItem.findUnique({
        where: { uuid: debitedUserItemId },
        select: { balance: true, user_info_uuid: true }, // Buscar saldo e ID do usuário
      });
      if (!debitedUserItem) {
        throw new CustomError(
          `Debited UserItem with UUID ${debitedUserItemId} not found.`,
          404
        );
      }
      // Verificar se o item pertence ao usuário correto (segurança adicional)
      if (debitedUserItem.user_info_uuid !== userInfoUuid.uuid) {
        throw new CustomError(
          `Debited UserItem ${debitedUserItemId} does not belong to user ${userInfoUuid}.`,
          409
        );
      }

      // Verificação atômica do saldo
      await claimPendingTransaction(tx, transactionId);
      const debitedUserItemBalanceAfter = await debitUserItemGuarded(
        tx,
        debitedUserItemId,
        totalAmountToDecrement,
        `Insufficient balance in UserItem ${debitedUserItemId}. Required: ${totalAmountToDecrement}`
      );
      const debitedUserItemBalanceBefore =
        debitedUserItemBalanceAfter + totalAmountToDecrement;

      // 2. Buscar UserItem "Correct" para o cashback
      const correctUserItem = await tx.userItem.findFirst({
        where: {
          user_info_uuid: userInfoUuid.uuid, // Do mesmo usuário
          item_name: 'Correct', // Com o nome "Correct"
        },
        select: { uuid: true, balance: true },
      });

      if (!correctUserItem) {
        // Importante: O usuário PRECISA ter um item "Correct" para receber cashback
        throw new CustomError(
          `User ${userInfoUuid.uuid} does not have a 'Correct' UserItem to receive cashback.`,
          404
        );
      }
      const correctUserItemId = correctUserItem.uuid;

      let correctItemBalanceBeforeCashback: number;
      let correctItemBalanceAfterCashback: number;

      // Verificamos se ele pagou e recebeu cashback na MESMA carteira
      if (debitedUserItemId === correctUserItemId) {
        // Se for a mesma, o "saldo antes do cashback" é o saldo que sobrou APÓS o pagamento!
        correctItemBalanceBeforeCashback = debitedUserItemBalanceAfter;
      } else {
        // Se for uma carteira diferente, o saldo não foi tocado ainda.
        correctItemBalanceBeforeCashback = correctUserItem.balance;
      }

      // O saldo final é calculado em cima da variável correta
      correctItemBalanceAfterCashback = correctItemBalanceBeforeCashback + cashbackAmountToCreditUser;

      // 3. Buscar saldo atual da BusinessAccount
      const currentBusinessAccount = await tx.businessAccount.findFirst({
        // Usar findFirst pois a relação pode não ser unique no schema (embora devesse ser)
        where: { business_info_uuid: favoredBusinessInfoId }, // Busca pelo ID do BusinessInfo
        select: { uuid: true, balance: true }, // Seleciona o UUID e o saldo
      });
      if (!currentBusinessAccount) {
        // Se a conta da empresa DEVE existir para a transação, lançar erro
        throw new CustomError(
          `BusinessAccount associated with BusinessInfo ${favoredBusinessInfoId} not found.`,
          404
        );
      }
      const businessAccountId = currentBusinessAccount.uuid; // <<< Pega o UUID aqui
      let businessBalanceBefore = currentBusinessAccount.balance;
      let businessBalanceAfter =
        businessBalanceBefore + netAmountToCreditBusiness;

      // 4. Buscar CorrectAccount (assumindo que só existe uma)
      const currentCorrectAccount = await tx.correctAccount.findFirst({
        // findFirst pois não há ID único óbvio para buscar
        select: { uuid: true, balance: true }, // Seleciona o UUID e o saldo
      });
      if (!currentCorrectAccount) {
        // A conta da plataforma DEVE existir
        throw new CustomError(
          `CorrectAccount not found. System configuration error.`,
          500
        );
      }
      const correctAccountId = currentCorrectAccount.uuid; // <<< Pega o UUID aqui
      let correctBalanceBefore = currentCorrectAccount.balance;
      let correctBalanceAfter =
        correctBalanceBefore + netAmountToCreditPlatform;

      // --- Executar Atualizações ---

      // 6. Creditar BusinessAccount
      const businessRow = await tx.businessAccount.update({
        where: { uuid: businessAccountId }, // Usa o ID buscado
        data: {
          balance: { increment: netAmountToCreditBusiness },
          updated_at: transactionEntity.updated_at,
        },
      });
      businessBalanceAfter = businessRow.balance;
      businessBalanceBefore = businessRow.balance - netAmountToCreditBusiness;

      // 7. Creditar CorrectAccount
      const platformRow = await tx.correctAccount.update({
        where: { uuid: correctAccountId }, // Usa o ID buscado
        data: {
          balance: { increment: netAmountToCreditPlatform },
          updated_at: transactionEntity.updated_at,
        },
      });
      correctBalanceAfter = platformRow.balance;
      correctBalanceBefore = platformRow.balance - netAmountToCreditPlatform;
      // 8. Creditar CASHBACK no UserItem "Correct"
      const cashbackRow = await tx.userItem.update({
        where: { uuid: correctUserItemId },
        data: {
          balance: { increment: cashbackAmountToCreditUser },
          updated_at: transactionEntity.updated_at,
        },
      });
      correctItemBalanceAfterCashback = cashbackRow.balance;
      correctItemBalanceBeforeCashback = cashbackRow.balance - cashbackAmountToCreditUser;

      // 9. Histórico GASTO UserItem DEBITADO
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: debitedUserItemId,
          event_type: UserItemEventType.ITEM_SPENT,
          amount: -totalAmountToDecrement,
          balance_before: debitedUserItemBalanceBefore,
          balance_after: debitedUserItemBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 10. Histórico CASHBACK UserItem "Correct"
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: correctUserItemId,
          event_type: UserItemEventType.CASHBACK_RECEIVED,
          amount: cashbackAmountToCreditUser,
          balance_before: correctItemBalanceBeforeCashback,
          balance_after: correctItemBalanceAfterCashback,
          related_transaction_uuid: transactionId,
        },
      });

      // 11. Histórico BusinessAccount
      await tx.businessAccountHistory.create({
        data: {
          business_account_uuid: businessAccountId, // Usa o ID buscado
          event_type: BusinessAccountEventType.PAYMENT_RECEIVED,
          amount: netAmountToCreditBusiness,
          balance_before: businessBalanceBefore,
          balance_after: businessBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 12. Histórico CorrectAccount
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correctAccountId, // Usa o ID buscado
          event_type: CorrectAccountEventType.PLATFORM_FEE_COLLECTED,
          amount: netAmountToCreditPlatform,
          balance_before: correctBalanceBefore,
          balance_after: correctBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 13. Atualizar Status da Transação Original
      await tx.transactions.update({
        where: { uuid: transactionId },
        data: {
          status: 'success',
          user_item_uuid: debitedUserItemId,
          // Apenas atualizamos o que muda no final do processamento
          paid_at: newDateF(new Date()),
          updated_at: newDateF(new Date()),
        },
      });

      return {
        success: true,
        finalDebitedUserItemBalance: debitedUserItemBalanceAfter,
        user_cashback_amount: cashbackAmountToCreditUser,
      };
    }); // Fim do $transaction

    return {
      success: result.success,
      finalDebitedUserItemBalance: result.finalDebitedUserItemBalance,
      user_cashback_amount: cashbackAmountToCreditUser,
    }; // Retorna o resultado da transação
  }

  // Dentro da sua classe de implementação do ITransactionOrderRepository

  async processSplitPostPaidPayment(
    transactionEntity: TransactionEntity,
    userInfoUuid: Uuid
  ): Promise<{
    success: boolean;
    finalDebitedUserItemBalance: number;
    user_cashback_amount: number;
  }> {
    // 1. Extração de Dados da Entidade (em centavos)
    const dataToSave = transactionEntity.toJSON();
    const debitedUserItemId = dataToSave.user_item_uuid;
    const transactionId = dataToSave.uuid;
    const favoredBusinessInfoId = dataToSave.favored_business_info_uuid;
    const totalAmountToDecrement = dataToSave.net_price;
    const netAmountToCreateAsCredit = dataToSave.partner_credit_amount;
    // Taxa LÍQUIDA (taxa bruta menos o cashback que a plataforma dá ao usuário), como nos demais fluxos:
    // creditar a bruta e ainda pagar o cashback ao usuário criava dinheiro (R$ 1,00 a mais a cada R$ 100,00).
    const netAmountToCreditPlatform = dataToSave.platform_net_fee_amount;
    const cashbackAmountToCreditUser = dataToSave.cashback;

    // 2. Início da Transação Atômica
    const result = await prismaClient.$transaction(async (tx) => {
      // 2.1. Leitura e Validação do Benefício a ser Debitado (Limite de Crédito)
      const debitedUserItem = await tx.userItem.findUnique({
        where: { uuid: debitedUserItemId },
        select: {
          balance: true,
          user_info_uuid: true,
          item_uuid: true,
          business_info_uuid: true
        },
      });
      if (!debitedUserItem) {
        throw new CustomError(
          `Benefício (UUID: ${debitedUserItemId}) não encontrado.`,
          404
        );
      }

      if (!debitedUserItem.business_info_uuid) {
        throw new CustomError(
          `O benefício ${debitedUserItemId} não está vinculado a um empregador (business_info_uuid ausente).`,
          400
        );
      }

      if (debitedUserItem.user_info_uuid !== userInfoUuid.uuid) {
        throw new CustomError(
          `O benefício ${debitedUserItemId} não pertence ao usuário.`,
          403
        );
      }
      await claimPendingTransaction(tx, transactionId);
      const debitedUserItemBalanceAfter = await debitUserItemGuarded(
        tx,
        debitedUserItemId,
        totalAmountToDecrement,
        `Limite de crédito insuficiente no benefício.`
      );
      const debitedUserItemBalanceBefore =
        debitedUserItemBalanceAfter + totalAmountToDecrement;

      // 2.1.5 Leitura da Configuração de Ciclo do Empregador
      const employerDetails = await tx.employerItemDetails.findFirst({
        where: {
          item_uuid: debitedUserItem.item_uuid,
          business_info_uuid: debitedUserItem.business_info_uuid,
        },
        select: { cycle_end_day: true },
      });

      if (!employerDetails || !employerDetails.cycle_end_day) {
        throw new CustomError(
          `Dia de corte não configurado para o empregador neste benefício.`,
          404
        );
      }

      const employerCutoffDay = employerDetails.cycle_end_day;

      // 2.2. Leitura da Carteira de Cashback "Correct"
      const correctUserItem = await tx.userItem.findFirst({
        where: {
          user_info_uuid: userInfoUuid.uuid,
          item_name: 'Correct',
        },
        select: { uuid: true, balance: true },
      });
      if (!correctUserItem) {
        throw new CustomError(
          `Carteira 'Correct' do usuário não encontrada para receber cashback.`,
          404
        );
      }

      const correctUserItemId = correctUserItem.uuid;
      const correctItemBalanceBeforeCashback = correctUserItem.balance;
      const correctItemBalanceAfterCashback =
        correctItemBalanceBeforeCashback + cashbackAmountToCreditUser;

      // 2.3. Leitura da Conta do Parceiro (para obter o UUID de referência)
      const partnerBusinessAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: favoredBusinessInfoId },
        select: { uuid: true },
      });
      if (!partnerBusinessAccount) {
        throw new CustomError(
          `Conta do parceiro (BusinessInfo: ${favoredBusinessInfoId}) não encontrada.`,
          404
        );
      }
      const partnerBusinessAccountId = partnerBusinessAccount.uuid;

      // 2.4. Leitura da Conta da Plataforma
      const currentCorrectAccount = await tx.correctAccount.findFirst({
        select: { uuid: true, balance: true },
      });
      if (!currentCorrectAccount) {
        throw new CustomError(
          `Conta da plataforma 'Correct' não encontrada. Erro de sistema.`,
          500
        );
      }

      const correctAccountId = currentCorrectAccount.uuid;
      const correctBalanceBefore = currentCorrectAccount.balance;
      const correctBalanceAfter =
        correctBalanceBefore + netAmountToCreditPlatform;

      // --- 3. Execução das Operações de Escrita ---

      // 3.2. Creditar a taxa na conta da Correct
      await tx.correctAccount.update({
        where: { uuid: correctAccountId },
        data: { balance: { increment: netAmountToCreditPlatform } },
      });

      // 3.3. Creditar o cashback na carteira "Correct" do usuário
      await tx.userItem.update({
        where: { uuid: correctUserItemId },
        data: { balance: { increment: cashbackAmountToCreditUser } },
      });

      // 3.4. PONTO CHAVE: Criar o registro de Crédito para o Parceiro com a nova lógica de ciclo
      // const settlementDate = calculatePostPaid(
      //   new Date()
      // );
      const employerInfo = await tx.businessInfo.findUnique({
        where: { uuid: debitedUserItem.business_info_uuid },
        select: { timezone: true },
      });
      const settlementDate = calculatePostPaidCycleSettlementDateAsDate(
        new Date(),
        employerCutoffDay,
        employerInfo?.timezone || 'America/Campo_Grande'
      );

      await tx.partnerCredit.create({
        data: {
          business_account_uuid: partnerBusinessAccountId,
          original_transaction_uuid: transactionId,
          balance: netAmountToCreateAsCredit,
          spent_amount: 0,
          status: 'PENDING',
          availability_date: settlementDate, // Passando o objeto Date, como recomendado
        },
      });

      // --- 4. Criação dos Registros de Histórico ---

      // 4.1. Históricos de débito e cashback do usuário
      await tx.userItemHistory.createMany({
        data: [
          {
            user_item_uuid: debitedUserItemId,
            event_type: 'ITEM_SPENT',
            amount: -totalAmountToDecrement,
            balance_before: debitedUserItemBalanceBefore,
            balance_after: debitedUserItemBalanceAfter,
            related_transaction_uuid: transactionId,
          },
          {
            user_item_uuid: correctUserItemId,
            event_type: 'CASHBACK_RECEIVED',
            amount: cashbackAmountToCreditUser,
            balance_before: correctItemBalanceBeforeCashback,
            balance_after: correctItemBalanceAfterCashback,
            related_transaction_uuid: transactionId,
          },
        ],
      });

      // 4.2. Histórico da taxa da plataforma
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correctAccountId,
          event_type: 'PLATFORM_FEE_COLLECTED',
          amount: netAmountToCreditPlatform,
          balance_before: correctBalanceBefore,
          balance_after: correctBalanceAfter,
          related_transaction_uuid: transactionId,
        },
      });

      // 4.3. Atualizar a transação principal para "success"
      await tx.transactions.update({
        where: { uuid: transactionId },
        data: {
          status: 'success',
          user_item_uuid: debitedUserItemId,
          paid_at: newDateF(new Date()),
          updated_at: newDateF(new Date()),
        },
      });

      // 5. Retorno
      return {
        success: true,
        finalDebitedUserItemBalance: debitedUserItemBalanceAfter,
        user_cashback_amount: cashbackAmountToCreditUser,
      };
    });

    return result;
  }

  async savePOSTransaction(
    entity: TransactionEntity
  ): Promise<TransactionEntity> {
    const dataToSave = entity.toJSON();
    const createdTxData = await prismaClient.transactions.create({
      data: {
        uuid: dataToSave.uuid,
        favored_user_uuid: dataToSave.favored_user_uuid,
        favored_business_info_uuid:
          dataToSave.favored_business_info_uuid,
        payer_business_info_uuid: dataToSave.payer_business_info_uuid,
        original_price: dataToSave.original_price,
        discount_percentage: dataToSave.discount_percentage,
        net_price: dataToSave.net_price,
        fee_percentage: dataToSave.fee_percentage,
        fee_amount: dataToSave.fee_amount,
        partner_credit_amount: dataToSave.partner_credit_amount,
        platform_net_fee_amount: dataToSave.platform_net_fee_amount,
        cashback: dataToSave.cashback,
        description: dataToSave.description,
        status: dataToSave.status,
        transaction_type: dataToSave.transaction_type,
        favored_partner_user_uuid: dataToSave.favored_partner_user_uuid,
        created_at: dataToSave.created_at,
      },
    });
    // CRUCIAL: Após criar, buscamos novamente para ter todos os dados
    // e hidratamos para retornar uma instância de classe real.
    const finalTxData = await prismaClient.transactions.findUnique({
      where: { uuid: createdTxData.uuid },
    });

    const transactionProps: TransactionProps = {
      uuid: new Uuid(finalTxData.uuid),
      user_item_uuid: finalTxData.user_item_uuid
        ? new Uuid(finalTxData.user_item_uuid)
        : null,
      favored_user_uuid: finalTxData.favored_user_uuid
        ? new Uuid(finalTxData.favored_user_uuid)
        : null,
      favored_business_info_uuid: finalTxData.favored_business_info_uuid
        ? new Uuid(finalTxData.favored_business_info_uuid)
        : null,
      original_price: finalTxData.original_price,
      discount_percentage: finalTxData.discount_percentage,
      net_price: finalTxData.net_price,
      fee_percentage: finalTxData.fee_percentage,
      fee_amount: finalTxData.fee_amount,
      partner_credit_amount: finalTxData.partner_credit_amount,
      platform_net_fee_amount: finalTxData.platform_net_fee_amount,
      cashback: finalTxData.cashback,
      description: finalTxData.description,
      status: finalTxData.status,
      transaction_type: finalTxData.transaction_type,
      favored_partner_user_uuid: finalTxData.favored_partner_user_uuid
        ? new Uuid(finalTxData.favored_partner_user_uuid)
        : null,
      paid_at: finalTxData.paid_at,
      created_at: finalTxData.created_at,
      updated_at: finalTxData.updated_at,
    };

    return TransactionEntity.hydrate(transactionProps);
  }
  //*********************** Version without cashback ************************
  // public async processPaymentByBusiness(
  //   params: ProcessPaymentByBusinessParams
  // ): Promise<ProcessPaymentByBusinessResult> {
  //   const {
  //     transaction,
  //     payerAccount,
  //     payerCredits,
  //     sellerBusinessInfoId,
  //   } = params;

  //   const result = await prismaClient.$transaction(async (tx) => {
  //     // --- PASSO 1: INICIALIZAÇÃO E PREPARAÇÃO ---
  //     const transactionJson = transaction.toJSON();
  //     let amountToPayInCents = transactionJson.net_price;
  //     let totalPaidFromCredits = 0;
  //     let totalPaidFromLiquid = 0;

  //     // --- PASSO 2: BUSCAR A CONTA DO VENDEDOR ---
  //     const sellerAccount = await tx.businessAccount.findFirst({
  //       where: { business_info_uuid: sellerBusinessInfoId },
  //     });
  //     if (!sellerAccount) {
  //       throw new CustomError(
  //         'Conta do parceiro vendedor não encontrada.',
  //         404
  //       );
  //     }

  //     // --- PASSO 3: LÓGICA DE CONSUMO DE CRÉDITOS (FIFO) ---
  //     for (const creditToSpend of payerCredits) {
  //       if (amountToPayInCents <= 0) break; // Para o loop se o pagamento já foi coberto

  //       const creditBalanceInCents = creditToSpend.toJSON().balance; // Pega o saldo em centavos
  //       const spendAmount = Math.min(
  //         amountToPayInCents,
  //         creditBalanceInCents
  //       );

  //       // 1. Aplica a regra de negócio na entidade (diminui o saldo interno)
  //       creditToSpend.spend(spendAmount);
  //       const updatedCreditJson = creditToSpend.toJSON();

  //       // 2. Persiste a alteração do crédito gasto no banco
  //       await tx.partnerCredit.update({
  //         where: { uuid: updatedCreditJson.uuid },
  //         data: {
  //           balance: { decrement: spendAmount },
  //           spent_amount: { increment: spendAmount },
  //         },
  //       });

  //       // 3. Calcula a NOVA data de liquidação para o vendedor
  //       const newSettlementDate = calculateB2BCycleSettlementDateAsDate(
  //         new Date()
  //       );

  //       // 4. Cria o novo crédito para o vendedor (transferência do recebível)
  //       await tx.partnerCredit.create({
  //         data: {
  //           business_account_uuid: sellerAccount.uuid,
  //           original_transaction_uuid: transactionJson.uuid,
  //           balance: spendAmount,
  //           spent_amount: 0,
  //           status: 'PENDING',
  //           availability_date: newSettlementDate,
  //         },
  //       });

  //       // 5. Registra o gasto do crédito para fins de auditoria
  //       await tx.partnerCreditSpend.create({
  //         data: {
  //           partner_credit_uuid: creditToSpend.uuid.uuid,
  //           spending_transaction_uuid: transactionJson.uuid,
  //           amount_spent: spendAmount,
  //         },
  //       });

  //       // 6. Atualiza os contadores
  //       totalPaidFromCredits += spendAmount;
  //       amountToPayInCents -= spendAmount;
  //     }

  //     // --- PASSO 4: LÓGICA DE CONSUMO DE SALDO LÍQUIDO (SE NECESSÁRIO) ---
  //     if (amountToPayInCents > 0) {
  //       totalPaidFromLiquid = amountToPayInCents;
  //       const payerAccountJson = payerAccount.toJSON();

  //       // 1. Debita do saldo líquido do pagador
  //       const updatedPayerAccount = await tx.businessAccount.update({
  //         where: { uuid: payerAccountJson.uuid },
  //         data: { balance: { decrement: totalPaidFromLiquid } },
  //       });

  //       // Trava de segurança anti-concorrência
  //       if (updatedPayerAccount.balance < 0) {
  //         throw new CustomError("Saldo líquido do parceiro ficou negativo durante a liquidação. Transação abortada.", 402);
  //       }

  //       // 2. Credita no saldo líquido do vendedor
  //       const updatedSellerAccount = await tx.businessAccount.update({
  //         where: { uuid: sellerAccount.uuid },
  //         data: { balance: { increment: totalPaidFromLiquid } },
  //       });

  //       // 3. Cria históricos para a movimentação de saldo líquido
  //       await tx.businessAccountHistory.createMany({
  //         data: [
  //           {
  //             // Histórico de débito para o pagador
  //             business_account_uuid: payerAccountJson.uuid,
  //             event_type: 'PAYOUT_PROCESSED', // ou um tipo mais específico como "P2P_PAYMENT_SENT"
  //             amount: -totalPaidFromLiquid,
  //             balance_before: payerAccountJson.balance,
  //             balance_after: updatedPayerAccount.balance,
  //             related_transaction_uuid: transactionJson.uuid,
  //           },
  //           {
  //             // Histórico de crédito para o vendedor
  //             business_account_uuid: sellerAccount.uuid,
  //             event_type: 'PAYMENT_RECEIVED',
  //             amount: totalPaidFromLiquid,
  //             balance_before: sellerAccount.balance,
  //             balance_after: updatedSellerAccount.balance,
  //             related_transaction_uuid: transactionJson.uuid,
  //           },
  //         ],
  //       });
  //     }

  //     // --- PASSO 5: FINALIZAÇÃO DA TRANSAÇÃO ORIGINAL ---
  //     await tx.transactions.update({
  //       where: { uuid: transactionJson.uuid },
  //       data: {
  //         status: 'success',
  //         paid_at: newDateF(new Date()),
  //         updated_at: newDateF(new Date()),
  //         payer_business_info_uuid:
  //           payerAccount.toJSON().business_info_uuid,
  //       },
  //     });

  //     // --- PASSO 6: RETORNO PARA O USE CASE ---
  //     const finalPayerAccountState = await tx.businessAccount.findUnique({
  //       where: { uuid: payerAccount.uuid.uuid },
  //     });

  //     return {
  //       amountPaidFromCredits: totalPaidFromCredits,
  //       amountPaidFromLiquidBalance: totalPaidFromLiquid,
  //       payerFinalLiquidBalance: finalPayerAccountState.balance,
  //     };
  //   });

  //   return result;
  // }
  public async processPaymentByBusiness(
    params: ProcessPaymentByBusinessParams
  ): Promise<ProcessPaymentByBusinessResult> {
    const {
      transaction,
      payerAccount,
      payerCredits,
      sellerBusinessInfoId,
    } = params;

    const result = await prismaClient.$transaction(async (tx) => {
      // --- PASSO 1: INICIALIZAÇÃO E PREPARAÇÃO ---
      const transactionJson = transaction.toJSON();
      // Reivindica a cobrança: dois pagamentos simultâneos da mesma cobrança não podem passar os dois.
      await claimPendingTransaction(tx, transactionJson.uuid);
      let amountToPayInCents = transactionJson.net_price;
      const cashbackAmountToCreditPayer = transactionJson.cashback || 0; // O Cashback total da compra
      
      const partnerCreditAmount = transactionJson.partner_credit_amount; // O que o parceiro Vendedor recebe
      const platformNetFeeAmount = transactionJson.platform_net_fee_amount; // O que a plataforma recebe

      let totalPaidFromCredits = 0;
      let totalPaidFromLiquid = 0;
      
      let remainingSellerCreditToCreate = partnerCreditAmount; // Limite de recebíveis que o vendedor vai ganhar

      const payerAccountJson = payerAccount.toJSON();
      let currentPayerBalance = payerAccountJson.balance; // Foto inicial do saldo pagador

      // --- PASSO 2: BUSCAR A CONTA DO VENDEDOR E DA CORRECT ---
      const sellerAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: sellerBusinessInfoId },
      });
      if (!sellerAccount) {
        throw new CustomError(
          'Conta do parceiro vendedor não encontrada.',
          404
        );
      }

      const correctAccount = await tx.correctAccount.findFirst();
      if (!correctAccount) {
        throw new CustomError('Conta da plataforma Correct não encontrada.', 500);
      }

      // --- PASSO 3: LÓGICA DE CONSUMO DE CRÉDITOS (FIFO) ---
      for (const creditToSpend of payerCredits) {
        if (amountToPayInCents <= 0) break; // Para o loop se o pagamento já foi coberto

        const creditBalanceInCents = creditToSpend.toJSON().balance;
        const spendAmount = Math.min(
          amountToPayInCents,
          creditBalanceInCents
        );

        // 1. Aplica a regra de negócio na entidade
        creditToSpend.spend(spendAmount);
        const updatedCreditJson = creditToSpend.toJSON();

        // 2. Persiste a alteração do crédito gasto no banco
        // Condicional: o crédito ainda precisa estar pendente e com saldo (a rotina de liberação pode tê-lo liquidado).
        const spent = await tx.partnerCredit.updateMany({
          where: { uuid: updatedCreditJson.uuid, status: 'PENDING', balance: { gte: spendAmount } },
          data: {
            balance: { decrement: spendAmount },
            spent_amount: { increment: spendAmount },
          },
        });
        if (spent.count === 0) {
          throw new CustomError('Um dos créditos mudou durante o pagamento. Tente novamente.', 409);
        }

        // 3. Calcula a NOVA data de liquidação para o vendedor
        const newSettlementDate = calculateB2BCycleSettlementDateAsDate(
          new Date()
        );

        // 4. Cria o novo crédito para o vendedor (apenas até o limite do que ele tem direito)
        const sellerCreditAmountToCreate = Math.min(spendAmount, remainingSellerCreditToCreate);
        if (sellerCreditAmountToCreate > 0) {
          await tx.partnerCredit.create({
            data: {
              business_account_uuid: sellerAccount.uuid,
              original_transaction_uuid: transactionJson.uuid,
              balance: sellerCreditAmountToCreate,
              spent_amount: 0,
              status: 'PENDING',
              availability_date: newSettlementDate,
            },
          });
          remainingSellerCreditToCreate -= sellerCreditAmountToCreate;
        }

        // 5. Registra o gasto do crédito para fins de auditoria
        await tx.partnerCreditSpend.create({
          data: {
            partner_credit_uuid: creditToSpend.uuid.uuid,
            spending_transaction_uuid: transactionJson.uuid,
            amount_spent: spendAmount,
          },
        });

        // 6. Atualiza os contadores
        totalPaidFromCredits += spendAmount;
        amountToPayInCents -= spendAmount;
      }

      // --- PASSO 4: LÓGICA DE CONSUMO DE SALDO LÍQUIDO (SE NECESSÁRIO) ---
      if (amountToPayInCents > 0) {
        totalPaidFromLiquid = amountToPayInCents;

        // 1. Debita do saldo líquido do pagador
        const updatedPayerAccount = await tx.businessAccount.update({
          where: { uuid: payerAccountJson.uuid },
          data: { balance: { decrement: totalPaidFromLiquid } },
        });

        // Trava de segurança anti-concorrência
        if (updatedPayerAccount.balance < 0) {
          throw new CustomError("Saldo líquido do parceiro ficou negativo durante a liquidação. Transação abortada.", 402);
        }

        // 3. Cria históricos para a movimentação de saldo líquido (B2B pagador)
        await tx.businessAccountHistory.create({
          data: {
            business_account_uuid: payerAccountJson.uuid,
            event_type: 'PAYOUT_PROCESSED',
            amount: -totalPaidFromLiquid,
            balance_before: updatedPayerAccount.balance + totalPaidFromLiquid, // Saldo antes, calculado a partir do saldo real do banco
            balance_after: updatedPayerAccount.balance, // Foto exata do banco agora
            related_transaction_uuid: transactionJson.uuid,
          },
        });

        // 4. Atualiza a foto do saldo na memória para o próximo passo
        currentPayerBalance = updatedPayerAccount.balance;
      }

      // --- PASSO 5: DISTRIBUIÇÃO LÍQUIDA PARA VENDEDOR E PLATAFORMA ---
      // O Vendedor recebe em líquido aquilo que não foi coberto por PartnerCredits.
      // E a Correct recebe sua taxa de plataforma em líquido.
      
      const sellerLiquidToReceive = remainingSellerCreditToCreate;
      if (sellerLiquidToReceive > 0) {
        const updatedSellerAccount = await tx.businessAccount.update({
          where: { uuid: sellerAccount.uuid },
          data: { balance: { increment: sellerLiquidToReceive } },
        });

        await tx.businessAccountHistory.create({
          data: {
            business_account_uuid: sellerAccount.uuid,
            event_type: 'PAYMENT_RECEIVED',
            amount: sellerLiquidToReceive,
            balance_before: updatedSellerAccount.balance - sellerLiquidToReceive,
            balance_after: updatedSellerAccount.balance,
            related_transaction_uuid: transactionJson.uuid,
          },
        });
      }

      if (platformNetFeeAmount > 0) {
        const updatedCorrectAccount = await tx.correctAccount.update({
          where: { uuid: correctAccount.uuid },
          data: { balance: { increment: platformNetFeeAmount } },
        });

        await tx.correctAccountHistory.create({
          data: {
            correct_account_uuid: correctAccount.uuid,
            event_type: CorrectAccountEventType.PLATFORM_FEE_COLLECTED,
            amount: platformNetFeeAmount,
            balance_before: updatedCorrectAccount.balance - platformNetFeeAmount,
            balance_after: updatedCorrectAccount.balance,
            related_transaction_uuid: transactionJson.uuid,
          },
        });
      }

      // --- PASSO 6: CRÉDITO DE CASHBACK (NOVO!) ---
      if (cashbackAmountToCreditPayer > 0) {
        // 1. Adiciona o dinheiro na conta da empresa pagadora
        const updatedPayerAccountWithCashback = await tx.businessAccount.update({
          where: { uuid: payerAccountJson.uuid },
          data: { balance: { increment: cashbackAmountToCreditPayer } },
        });

        // 2. Salva o histórico protegendo contra viagem no tempo
        await tx.businessAccountHistory.create({
          data: {
            business_account_uuid: payerAccountJson.uuid,
            event_type: 'CASHBACK_RECEIVED',
            amount: cashbackAmountToCreditPayer,
            balance_before: updatedPayerAccountWithCashback.balance - cashbackAmountToCreditPayer,
            balance_after: updatedPayerAccountWithCashback.balance, // Saldo final final
            related_transaction_uuid: transactionJson.uuid,
          },
        });
      }

      // --- PASSO 7: FINALIZAÇÃO DA TRANSAÇÃO ORIGINAL ---
      await tx.transactions.update({
        where: { uuid: transactionJson.uuid },
        data: {
          status: 'success',
          paid_at: newDateF(new Date()),
          updated_at: newDateF(new Date()),
          payer_business_info_uuid: payerAccountJson.business_info_uuid,
        },
      });

      // --- PASSO 8: RETORNO PARA O USE CASE ---
      const finalPayerAccountState = await tx.businessAccount.findUnique({
        where: { uuid: payerAccountJson.uuid },
      });

      return {
        amountPaidFromCredits: totalPaidFromCredits,
        amountPaidFromLiquidBalance: totalPaidFromLiquid,
        payerFinalLiquidBalance: finalPayerAccountState!.balance,
      };
    });

    return result;
  }
  async find(id: Uuid): Promise<TransactionEntity | null> {
    // 1. Busca os dados brutos da transação no banco de dados
    const transactionData = await prismaClient.transactions.findUnique({
      where: {
        uuid: id.uuid,
      },
    });

    if (!transactionData) {
      return null;
    }

    // 2. Prepara as 'props' para a hidratação, convertendo strings para Value Objects
    const transactionProps: TransactionProps = {
      uuid: new Uuid(transactionData.uuid),
      user_item_uuid: transactionData.user_item_uuid
        ? new Uuid(transactionData.user_item_uuid)
        : null,
      favored_user_uuid: transactionData.favored_user_uuid
        ? new Uuid(transactionData.favored_user_uuid)
        : null,
      favored_business_info_uuid:
        transactionData.favored_business_info_uuid
          ? new Uuid(transactionData.favored_business_info_uuid)
          : null,
      original_price: transactionData.original_price,
      discount_percentage: transactionData.discount_percentage,
      net_price: transactionData.net_price,
      fee_percentage: transactionData.fee_percentage,
      fee_amount: transactionData.fee_amount,
      partner_credit_amount: transactionData.partner_credit_amount,
      platform_net_fee_amount: transactionData.platform_net_fee_amount,
      cashback: transactionData.cashback,
      description: transactionData.description,
      status: transactionData.status,
      transaction_type: transactionData.transaction_type,
      favored_partner_user_uuid: transactionData.favored_partner_user_uuid
        ? new Uuid(transactionData.favored_partner_user_uuid)
        : null,
      paid_at: transactionData.paid_at,
      payer_business_info_uuid: transactionData.payer_business_info_uuid
        ? new Uuid(transactionData.payer_business_info_uuid)
        : null,
      created_at: transactionData.created_at,
      updated_at: transactionData.updated_at,
    };

    // 3. Usa o método estático 'hydrate' para reconstruir a entidade completa.
    //    Isso garante que o objeto retornado seja uma instância de classe real.
    return TransactionEntity.hydrate(transactionProps);
  }

  async create(entity: TransactionEntity): Promise<void> {
    const dataToPersist = {
      // IDs Básicos
      uuid: entity.uuid.uuid,
      created_at: entity.created_at,
      updated_at: new Date().toISOString(), // Atualiza sempre que salvar

      subscription_uuid: entity.subscription_uuid?.uuid ?? null,

      user_item_uuid: entity.user_item_uuid?.uuid ?? null,
      favored_user_uuid: entity.favored_user_uuid?.uuid ?? null,
      favored_business_info_uuid:
        entity.favored_business_info_uuid?.uuid ?? null,
      payer_business_info_uuid:
        entity.payer_business_info_uuid?.uuid ?? null,
      favored_partner_user_uuid:
        entity.favored_partner_user_uuid?.uuid ?? null,
      original_price: Math.round(entity.original_price * 100),
      net_price: Math.round(entity.net_price * 100),
      fee_amount: Math.round(entity.fee_amount * 100),
      cashback: Math.round(entity.cashback * 100),
      platform_net_fee_amount: Math.round(
        entity.platform_net_fee_amount * 100
      ),
      partner_credit_amount: Math.round(
        entity.partner_credit_amount * 100
      ),
      discount_percentage: Math.round(entity.discount_percentage * 10000),
      fee_percentage: Math.round((entity.fee_percentage ?? 0) * 10000),
      description: entity.description,
      status: entity.status,
      transaction_type: entity.transaction_type,

      // Dados do Provedor / Pix
      provider_tx_id: entity.provider_tx_id,
      pix_e2e_id: entity.pix_e2e_id,
      paid_at: entity.paid_at ?? null,

      // Outros
      used_offline_token_code: entity.used_offline_token_code ?? null,
      // item_uuid: entity.item_uuid ?? null, // Se este campo existir no prisma schema
    };

    // --- PERSISTÊNCIA ---
    await prismaClient.transactions.create({
      data: dataToPersist,
    });
  }
  async update(entity: TransactionEntity): Promise<void> {
    throw new CustomError('Method not implemented.');
  }
  async cancelTransaction(id: Uuid): Promise<void> {
    await prismaClient.transactions.update({
      where: { uuid: id.uuid },
      data: {
        status: 'cancelled',
        updated_at: newDateF(new Date()),
      },
    })
  }

  async cancelAbandonedPOSTransactions(cutoffDate: string): Promise<number> {
    const result = await prismaClient.transactions.updateMany({
      where: {
        status: TransactionStatus.pending,
        transaction_type: TransactionType.POS_PAYMENT,
        created_at: {
          lte: cutoffDate,
        },
      },
      data: {
        status: TransactionStatus.cancelled,
        updated_at: newDateF(new Date()),
      },
    });

    return result.count;
  }

  async executeTeiTransfer(data: ExecuteTeiTransferDTO): Promise<void> {
    const { payerUserItemUuid, payeeUserItemUuid, amount, transactionData } = data;

    await prismaClient.$transaction(async (tx) => {
      // 1. LEITURA E TRAVA (Pagador)
      const payerUserItem = await tx.userItem.findUnique({ where: { uuid: payerUserItemUuid } });
      if (!payerUserItem) throw new CustomError("Conta do pagador não encontrada.", 404);

      // Débito condicional no banco: só desconta se o saldo ainda cobrir o valor.
      if (!(amount > 0)) throw new CustomError("Valor inválido.", 400);
      const payerBalanceAfter = await debitUserItemGuarded(
        tx,
        payerUserItemUuid,
        amount,
        "Saldo insuficiente."
      );
      const payerBalanceBefore = payerBalanceAfter + amount;

      // 2. LEITURA (Recebedor)
      const payeeUserItem = await tx.userItem.findUnique({ where: { uuid: payeeUserItemUuid } });
      if (!payeeUserItem) throw new CustomError("Conta do recebedor não encontrada.", 404);

      // 3. CRÉDITO ao recebedor (incremento atômico, nunca saldo absoluto)
      const payeeRow = await tx.userItem.update({
        where: { uuid: payeeUserItemUuid },
        data: { balance: { increment: amount }, updated_at: newDateF(new Date()) }
      });
      const payeeBalanceAfter = payeeRow.balance;
      const payeeBalanceBefore = payeeBalanceAfter - amount;

      // 4. REGISTRO GLOBAL (Transactions)
      const transaction = await tx.transactions.create({
        data: {
          user_item_uuid: payerUserItemUuid,
          favored_user_uuid: transactionData.payeeUserInfoUuid,
          net_price: amount,
          original_price: amount,
          transaction_type: TransactionType.P2P_TRANSFER,
          status: TransactionStatus.success,
          description: transactionData.description || "Transferência TEI",
          created_at: newDateF(new Date()),
          // Campos zerados
          discount_percentage: 0, fee_percentage: 0, fee_amount: 0,
          platform_net_fee_amount: 0, partner_credit_amount: 0, cashback: 0,
        }
      });
      const transactionUuid = transaction.uuid;

      // 5 & 6. REGISTRO DETALHADO (UserItemHistory)
      await tx.userItemHistory.create({
        data: {
          user_item_uuid: payerUserItemUuid,
          event_type: UserItemEventType.TEI_SENT,
          amount: -amount,
          balance_before: payerBalanceBefore,
          balance_after: payerBalanceAfter,
          related_transaction_uuid: transactionUuid,
        }
      });

      await tx.userItemHistory.create({
        data: {
          user_item_uuid: payeeUserItemUuid,
          event_type: UserItemEventType.TEI_RECEIVED,
          amount: amount,
          balance_before: payeeBalanceBefore,
          balance_after: payeeBalanceAfter,
          related_transaction_uuid: transactionUuid,
        }
      });
    });
  }

  async findApprovedByItemAndPeriod(
    businessInfoUuid: string,
    itemUuid: string,
    startDate: string,
    endDate: string
  ): Promise<ApprovedTransactionWithUserOutput[]> {

    const transactions = await prismaClient.transactions.findMany({
      where: {
        // Filtramos as transações baseadas na carteira do usuário (UserItem)
        // que pertence àquela empresa e àquele benefício específico
        UserItem: {
          business_info_uuid: businessInfoUuid,
          item_uuid: itemUuid
        },
        created_at: {
          gte: startDate,
          lte: endDate,
        },
        status: 'success',
      },
      select: {
        net_price: true,
        UserItem: {
          select: {
            UserInfo: {
              select: {
                full_name: true,
                document: true,
                Employee: {
                  where: {
                    business_info_uuid: businessInfoUuid,
                  },
                  select: {
                    company_internal_code: true,
                  },
                  take: 1,
                },
              },
            },
          },
        },
      },
    });

    return transactions;
  }


  findAll(): Promise<TransactionEntity[]> {
    throw new CustomError('Method not implemented.');
  }

  async findGroupsByEmployerItemDetails(
    employerItemDetailsUuid: string
  ): Promise<BenefitGroupSnapshot[]> {
    const groups = await prismaClient.benefitGroups.findMany({
      where: {
        employer_item_details_uuid: employerItemDetailsUuid,
      },
      select: {
        uuid: true,
        value: true, // O valor integral do limite configurado para este grupo
      },
    });

    return groups;
  }

  async findActiveUserItemsByGroup(
    groupUuid: string
  ): Promise<ActiveUserItemSnapshot[]> {
    const userItems = await prismaClient.userItem.findMany({
      where: {
        group_uuid: groupUuid,
        status: 'active', // Garante que não vamos dar limite para quem foi bloqueado/cancelado
      },
      select: {
        uuid: true,
        balance: true, // O saldo atual no momento da virada
      },
    });

    return userItems;
  }

  async executeRolloverTransaction(
    updates: RolloverTransactionData[]
  ): Promise<number> {
    if (updates.length === 0) return 0;

    // Preparamos um array com todas as operações (UPDATE no saldo e INSERT no histórico)
    const prismaOperations = updates.flatMap((update) => {
      // Calcula o quanto de limite estamos devolvendo para o histórico ficar transparente
      const amountDiff = update.newBalance - update.oldBalance;

      // 1. Ação de atualizar o saldo da carteira do usuário
      const updateUserItem = prismaClient.userItem.update({
        where: { uuid: update.userItemUuid },
        data: { balance: update.newBalance },
      });

      // 2. Ação de registrar a movimentação no extrato do usuário
      const createHistory = prismaClient.userItemHistory.create({
        data: {
          user_item_uuid: update.userItemUuid,
          event_type: 'LIMIT_RENEWED',
          amount: amountDiff,
          balance_before: update.oldBalance,
          balance_after: update.newBalance,
        },
      });

      // Retorna as duas Promises para o array achatado (flatMap)
      return [updateUserItem, createHistory];
    });

    // O $transaction garante o "Tudo ou Nada". Se qualquer update falhar, ele faz Rollback de tudo.
    await prismaClient.$transaction(prismaOperations);

    // Retorna a quantidade de carteiras que foram atualizadas com sucesso
    return updates.length;
  }

  async registerPlatformRevenue(amountInCents: number, eventType: any, transactionUuid: string): Promise<void> {
    // Busca a conta master da Correct (Como só tem uma, findFirst resolve perfeitamente)
    const masterAccount = await prismaClient.correctAccount.findFirst();

    if (!masterAccount) {
      throw new CustomError("Conta principal da Correct não encontrada no banco de dados.", 500);
    }

    const balanceBefore = masterAccount.balance;
    const balanceAfter = balanceBefore + amountInCents;

    // Atualiza o saldo e cria o histórico de forma atômica
    await prismaClient.$transaction([
      prismaClient.correctAccount.update({
        where: { uuid: masterAccount.uuid },
        data: { balance: balanceAfter }
      }),
      prismaClient.correctAccountHistory.create({
        data: {
          correct_account_uuid: masterAccount.uuid,
          event_type: eventType,
          amount: amountInCents,
          balance_before: balanceBefore,
          balance_after: balanceAfter,
          related_transaction_uuid: transactionUuid
        }
      })
    ]);
  }

  async refundPartnerSale(
    transactionEntity: TransactionEntity,
    reason: string
  ): Promise<{ success: boolean; netRefundedToUser: number }> {
    const transactionId = transactionEntity.uuid.uuid;
    const favoredBusinessInfoId = transactionEntity.favored_business_info_uuid?.uuid;
    const userItemId = transactionEntity.user_item_uuid?.uuid;
    const payerBusinessInfoId = transactionEntity.payer_business_info_uuid?.uuid;
    const partnerAmountToDebit = Math.round(transactionEntity.partner_credit_amount * 100);
    const platformFeeToDebit = Math.round(transactionEntity.platform_net_fee_amount * 100);
    const cashbackToDeduct = Math.round(transactionEntity.cashback * 100);
    const originalPrice = Math.round(transactionEntity.original_price * 100);
    const netPriceToRefund = Math.round(transactionEntity.net_price * 100);

    if (!favoredBusinessInfoId || (!userItemId && !payerBusinessInfoId)) {
      throw new CustomError("Transaction is missing necessary relationships for refund", 400);
    }

    const result = await prismaClient.$transaction(async (tx) => {
      // 0. Reivindica o estorno: só quem ainda encontra a venda como concluída segue. Dois estornos simultâneos
      //    (ou um estorno com uma cópia antiga da venda) perdem aqui e nada é devolvido duas vezes.
      const claimed = await tx.transactions.updateMany({
        where: { uuid: transactionId, status: 'success' },
        data: { status: 'cancelled', updated_at: newDateF(new Date()) }
      });
      if (claimed.count === 0) {
        throw new CustomError("Esta venda não está mais concluída (já foi estornada ou cancelada).", 409);
      }

      // 1. Busca BusinessAccount
      const businessAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: favoredBusinessInfoId },
        select: { uuid: true, balance: true }
      });
      if (!businessAccount) throw new CustomError("BusinessAccount not found", 404);

      // 1.5 Créditos da loja atrelados à venda. Uma compra B2B pode gerar vários (um por crédito gasto pela compradora).
      //     Cada crédito ainda pendente é cancelado. Condicional ao estado lido: se a loja gastou mais, ou a rotina
      //     liberou o crédito, no meio do caminho, o estorno não segue.
      const partnerCredits = await tx.partnerCredit.findMany({
        where: { original_transaction_uuid: transactionId }
      });
      // O que ainda está em crédito pendente sai com o cancelamento; o resto (saldo já recebido, liquidado ou gasto
      // na rede) precisa voltar do saldo sacável da loja.
      let pendingCreditRemaining = 0;
      for (const credit of partnerCredits) {
        if (credit.status !== 'PENDING') continue;
        const cancelledCredit = await tx.partnerCredit.updateMany({
          where: { uuid: credit.uuid, status: 'PENDING', balance: credit.balance, spent_amount: credit.spent_amount },
          data: { status: 'CANCELLED' }
        });
        if (cancelledCredit.count === 0) {
          throw new CustomError("O crédito da loja mudou durante o estorno. Tente novamente.", 409);
        }
        pendingCreditRemaining += credit.balance;
      }

      // 2. Busca CorrectAccount
      const correctAccount = await tx.correctAccount.findFirst({
        select: { uuid: true, balance: true }
      });
      if (!correctAccount) throw new CustomError("CorrectAccount not found", 500);

      // 3. Busca UserItem ou payerBusinessAccount
      let userItem = null;
      let payerBusinessAccount = null;

      if (userItemId) {
        userItem = await tx.userItem.findUnique({
          where: { uuid: userItemId },
          select: { uuid: true, balance: true, user_info_uuid: true }
        });
        if (!userItem) throw new CustomError("UserItem not found", 404);
      } else if (payerBusinessInfoId) {
        payerBusinessAccount = await tx.businessAccount.findFirst({
          where: { business_info_uuid: payerBusinessInfoId },
          select: { uuid: true, balance: true }
        });
        if (!payerBusinessAccount) throw new CustomError("Payer BusinessAccount not found", 404);
      }

      const partnerAmountFromBalance = Math.max(0, partnerAmountToDebit - pendingCreditRemaining);
      if (partnerAmountFromBalance > 0) {
        // Debita o parceiro de forma condicional: só se o saldo ainda cobrir o valor.
        const partnerDebited = await tx.businessAccount.updateMany({
          where: { uuid: businessAccount.uuid, balance: { gte: partnerAmountFromBalance } },
          data: { balance: { decrement: partnerAmountFromBalance } }
        });
        if (partnerDebited.count === 0) {
          throw new CustomError("Saldo insuficiente na conta do parceiro para realizar o estorno.", 400);
        }
        const partnerAfter = (await tx.businessAccount.findUniqueOrThrow({
          where: { uuid: businessAccount.uuid }, select: { balance: true }
        })).balance;
        await tx.businessAccountHistory.create({
          data: {
            business_account_uuid: businessAccount.uuid,
            event_type: 'REFUND_ISSUED',
            amount: -partnerAmountFromBalance,
            balance_before: partnerAfter + partnerAmountFromBalance,
            balance_after: partnerAfter,
            related_transaction_uuid: transactionId
          }
        });
      }

      // Debita Correct
      await tx.correctAccount.update({
        where: { uuid: correctAccount.uuid },
        data: { balance: { decrement: platformFeeToDebit } }
      });
      await tx.correctAccountHistory.create({
        data: {
          correct_account_uuid: correctAccount.uuid,
          event_type: 'OTHER',
          amount: -platformFeeToDebit,
          balance_before: correctAccount.balance,
          balance_after: correctAccount.balance - platformFeeToDebit,
          related_transaction_uuid: transactionId
        }
      });

      // Credita Usuário ou Parceiro Comprador
      if (userItem) {
        // Venda pós-pago que já entrou em fatura do empregador: o ciclo fechou, o limite já foi renovado e a fatura
        // não muda. O valor volta ao colaborador na carteira Correct (com extrato) e a linha da fatura é marcada.
        const invoiceLine = await findInvoiceLineForSale(tx, transactionId);
        if (invoiceLine) {
          await refundInvoicedSaleToCorrectWallet(tx, {
            userInfoUuid: userItem.user_info_uuid,
            transactionUuid: transactionId,
            invoiceLineUuid: invoiceLine.uuid,
            amount: netPriceToRefund,
          });
        } else {
          await tx.userItem.update({
            where: { uuid: userItem.uuid },
            data: { balance: { increment: netPriceToRefund } }
          });
          await tx.userItemHistory.create({
            data: {
              user_item_uuid: userItem.uuid,
              event_type: 'REFUND_RECEIVED',
              amount: netPriceToRefund,
              balance_before: userItem.balance,
              balance_after: userItem.balance + netPriceToRefund,
              related_transaction_uuid: transactionId
            }
          });
        }

        // Retira o cashback da carteira Correct
        if (cashbackToDeduct > 0 && userItem.user_info_uuid) {
          const correctUserItem = await tx.userItem.findFirst({
            where: {
              user_info_uuid: userItem.user_info_uuid,
              item_name: 'Correct'
            },
            select: { uuid: true, balance: true }
          });

          if (correctUserItem) {
            await tx.userItem.update({
              where: { uuid: correctUserItem.uuid },
              data: { balance: { decrement: cashbackToDeduct } }
            });
            await tx.userItemHistory.create({
              data: {
                user_item_uuid: correctUserItem.uuid,
                event_type: 'BALANCE_ADJUSTMENT',
                amount: -cashbackToDeduct,
                balance_before: correctUserItem.balance,
                balance_after: correctUserItem.balance - cashbackToDeduct,
                related_transaction_uuid: transactionId
              }
            });
          }
        }
      } else if (payerBusinessAccount) {
        // Créditos que a compradora gastou nesta compra voltam como crédito, se ainda pendentes.
        // Os que já foram liquidados não têm como voltar: essa parte volta como saldo.
        const spends = await tx.partnerCreditSpend.findMany({ where: { spending_transaction_uuid: transactionId } });
        let restoredAsCredit = 0;
        for (const spend of spends) {
          const restored = await tx.partnerCredit.updateMany({
            where: { uuid: spend.partner_credit_uuid, status: 'PENDING' },
            data: { balance: { increment: spend.amount_spent }, spent_amount: { decrement: spend.amount_spent } }
          });
          if (restored.count > 0) restoredAsCredit += spend.amount_spent;
        }

        const liquidRefund = netPriceToRefund - restoredAsCredit;
        if (liquidRefund > 0) {
          const after = (await tx.businessAccount.update({
            where: { uuid: payerBusinessAccount.uuid },
            data: { balance: { increment: liquidRefund } },
            select: { balance: true }
          })).balance;
          await tx.businessAccountHistory.create({
            data: {
              business_account_uuid: payerBusinessAccount.uuid,
              event_type: 'OTHER',
              amount: liquidRefund,
              balance_before: after - liquidRefund,
              balance_after: after,
              related_transaction_uuid: transactionId
            }
          });
        }

        // Retira o cashback que a compradora ganhou na compra. Como no estorno para o usuário, se ela já gastou o
        // cashback a conta pode ficar negativa e o próximo recebimento abate.
        if (cashbackToDeduct > 0) {
          const after = (await tx.businessAccount.update({
            where: { uuid: payerBusinessAccount.uuid },
            data: { balance: { decrement: cashbackToDeduct } },
            select: { balance: true }
          })).balance;
          await tx.businessAccountHistory.create({
            data: {
              business_account_uuid: payerBusinessAccount.uuid,
              event_type: 'OTHER',
              amount: -cashbackToDeduct,
              balance_before: after + cashbackToDeduct,
              balance_after: after,
              related_transaction_uuid: transactionId
            }
          });
        }
      }

      // (A venda já foi marcada como cancelada na reivindicação do passo 0.)
      return {
        success: true,
        netRefundedToUser: netPriceToRefund
      };
    });

    return result;
  }
  async findPartnerSalesPaginated(
    businessInfoUuid: string,
    page: number,
    limit: number
  ): Promise<PartnerSalesPaginatedResult> {
    const skip = (page - 1) * limit;
    const whereClause = {
      favored_business_info_uuid: businessInfoUuid,
    };

    const [totalCount, transactions] = await prismaClient.$transaction([
      prismaClient.transactions.count({ where: whereClause }),
      prismaClient.transactions.findMany({
        where: whereClause,
        orderBy: { created_at: 'desc' },
        skip,
        take: limit,
        include: {
          UserItem: { include: { UserInfo: true } },
          PartnerUser: true,
        },
      }),
    ]);

    const totalPages = Math.ceil(totalCount / limit);

    const formattedData = transactions.map((tx) => {
      let payerName = 'Cliente';
      if (tx.UserItem?.UserInfo?.full_name) {
        payerName = tx.UserItem.UserInfo.full_name;
      }

      let operatorName = null;
      if (tx.PartnerUser) {
        operatorName = tx.PartnerUser.name || tx.PartnerUser.user_name || null;
      }

      return {
        uuid: tx.uuid,
        amount: tx.net_price,
        status: tx.status,
        created_at: tx.created_at,
        paid_at: tx.paid_at,
        payerName,
        operatorName,
      };
    });

    return {
      data: formattedData,
      totalCount,
      totalPages,
    };
  }

  async findStatusById(
    id: string
  ): Promise<{ status: string; favored_business_info_uuid: string | null } | null> {
    const tx = await prismaClient.transactions.findUnique({
      where: { uuid: id },
      select: {
        status: true,
        favored_business_info_uuid: true,
      },
    });

    if (!tx) return null;

    return {
      status: tx.status,
      favored_business_info_uuid: tx.favored_business_info_uuid,
    };
  }
}
