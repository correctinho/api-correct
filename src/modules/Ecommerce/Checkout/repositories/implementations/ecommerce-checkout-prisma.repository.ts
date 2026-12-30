import { debitUserItemGuarded, postPaidSettlementDate } from '../../../../../infra/databases/money-guards';
import { IEcommerceCheckoutRepository, ProcessCheckoutData } from "../ecommerce-checkout.repository";
import { prismaClient } from "../../../../../infra/databases/prisma.config";
import { v4 as uuidV4 } from "uuid";
import { CustomError } from "../../../../../errors/custom.error";
import { newDateF } from "../../../../../utils/date";

export class EcommerceCheckoutPrismaRepository implements IEcommerceCheckoutRepository {
  async processCheckout(data: ProcessCheckoutData): Promise<{ ecommerce_order_uuid: string; delivery_status: string; order_status: string; confirmation_deadline: string | null; }> {
    const dataToSave = data.transactionEntity.toJSON();
    const debitedUserItemId = data.user_item_uuid.uuid;
    const transactionId = dataToSave.uuid;
    const favoredBusinessInfoId = data.cartEntity.business_info_uuid.uuid;
    const totalAmountToDecrement = dataToSave.net_price; // Valor total gasto (produtos + frete)

    // A plataforma fica com a taxa (calculada internamente na transação)
    const netAmountToCreditPlatform = dataToSave.platform_net_fee_amount;
    const netAmountToCreateAsCredit = dataToSave.partner_credit_amount;
    const cashbackAmountToCreditUser = dataToSave.cashback;

    // O pedido tem uuid próprio: o carrinho é reaproveitado nas próximas compras na mesma loja (um por cliente e loja).
    const ecommerceOrderUuid = uuidV4();

    // Pedido com entrega: o dinheiro fica em custódia até a entrega ser finalizada (ver Orders/services/order-settlement.ts).
    const holdFunds = data.freight_amount > 0;
    if (holdFunds) {
      const muralhaAccountId = process.env.MURALHA_ACCOUNT_UUID;
      const muralhaAccount = muralhaAccountId
        ? await prismaClient.businessAccount.findUnique({ where: { uuid: muralhaAccountId }, select: { uuid: true } })
        : null;
      if (!muralhaAccount) {
        throw new CustomError("Entrega indisponível no momento: conta da empresa de entregas não configurada.", 503);
      }
    }
    const confirmationMinutes = Number(process.env.DELIVERY_CONFIRMATION_MINUTES) || 10;
    const confirmationDeadline = holdFunds ? new Date(Date.now() + confirmationMinutes * 60 * 1000) : null;

    const result = await prismaClient.$transaction(async (tx) => {
      // 0. Fecha os itens do carrinho primeiro. Duas chamadas simultâneas (toque duplo em "pagar") disputam estas
      //    linhas: só a primeira encontra os itens; a outra vê zero, falha e é desfeita, sem cobrar duas vezes.
      const closedItems = await tx.cartItem.updateMany({
        where: { cart_uuid: data.cartEntity.uuid.uuid, deleted_at: null },
        data: { deleted_at: new Date() }
      });
      if (closedItems.count !== data.cartEntity.items.length) {
        throw new CustomError("Este carrinho já foi pago ou foi alterado. Confira seus pedidos.", 409);
      }

      // 0.5 Pós-pago: confere já na compra se o empregador tem dia de corte configurado. Com o dinheiro em custódia a data
      //     só seria calculada na liquidação, e uma configuração faltante travaria o pedido depois de cobrado.
      if (!data.isPrePaid) {
        await postPaidSettlementDate(tx, debitedUserItemId, new Date());
      }

      // 1. Débito condicional no banco: só desconta se o saldo ainda cobrir o valor (sem corrida entre dois carrinhos).
      const debitedUserItemBalanceAfter = await debitUserItemGuarded(
        tx,
        debitedUserItemId,
        totalAmountToDecrement,
        "Saldo insuficiente ou carteira não encontrada."
      );
      const debitedUserItemBalanceBefore = debitedUserItemBalanceAfter + totalAmountToDecrement;

      // Carteira Correct para Cashback
      const correctUserItem = await tx.userItem.findFirst({
        where: { user_info_uuid: data.user_info_uuid.uuid, item_name: 'Correct' },
        select: { uuid: true, balance: true }
      });

      if (!correctUserItem) {
        throw new CustomError("Carteira de cashback não encontrada.", 404);
      }

      const correctItemBalanceBeforeCashback = correctUserItem.balance;
      const correctItemBalanceAfterCashback = correctItemBalanceBeforeCashback + cashbackAmountToCreditUser;

      const partnerBusinessAccount = await tx.businessAccount.findFirst({
        where: { business_info_uuid: favoredBusinessInfoId },
        select: { uuid: true }
      });
      if (!partnerBusinessAccount) throw new CustomError("Conta do parceiro não encontrada.", 404);
      const partnerBusinessAccountId = partnerBusinessAccount.uuid;

      const currentCorrectAccount = await tx.correctAccount.findFirst({
        select: { uuid: true, balance: true }
      });

      if (!currentCorrectAccount) {
        throw new CustomError("Conta da plataforma não encontrada.", 500);
      }

      const correctAccountId = currentCorrectAccount.uuid;

      const correctBalanceBefore = currentCorrectAccount.balance;
      const correctBalanceAfter = correctBalanceBefore + netAmountToCreditPlatform;

      // 2. Cria a Transactions
      await tx.transactions.create({
        data: {
          uuid: transactionId,
          user_item_uuid: debitedUserItemId,
          favored_business_info_uuid: favoredBusinessInfoId,
          original_price: dataToSave.original_price,
          discount_percentage: dataToSave.discount_percentage,
          net_price: dataToSave.net_price,
          fee_percentage: dataToSave.fee_percentage,
          fee_amount: dataToSave.fee_amount,
          partner_credit_amount: dataToSave.partner_credit_amount,
          platform_net_fee_amount: dataToSave.platform_net_fee_amount,
          cashback: dataToSave.cashback,
          description: dataToSave.description,
          status: holdFunds ? 'pending' : 'success',
          transaction_type: dataToSave.transaction_type,
          created_at: newDateF(new Date()),
          paid_at: holdFunds ? null : newDateF(new Date()),
          updated_at: newDateF(new Date())
        }
      });

      // 2.1 Verifica Estoque e Decrementa
      for (const item of data.cartEntity.items) {
        const stockUpdated = await tx.products.updateMany({
          where: { uuid: item.product.uuid.uuid, stock: { gte: item.quantity } },
          data: { stock: { decrement: item.quantity } }
        });
        if (stockUpdated.count === 0) {
          throw new CustomError("Estoque insuficiente para um dos itens do carrinho.", 409);
        }
      }

      // 3. Atualiza Saldos (o débito já foi feito de forma condicional no passo 1)
      if (!holdFunds) {
        await tx.correctAccount.update({
          where: { uuid: correctAccountId },
          data: { balance: { increment: netAmountToCreditPlatform } }
        });

        await tx.userItem.update({
          where: { uuid: correctUserItem.uuid },
          data: { balance: { increment: cashbackAmountToCreditUser } }
        });

        if (data.isPrePaid) {
          await tx.businessAccount.update({
            where: { uuid: partnerBusinessAccountId },
            data: { balance: { increment: netAmountToCreateAsCredit } }
          });
        } else {
          const settlementDate = await postPaidSettlementDate(tx, debitedUserItemId, new Date());
          await tx.partnerCredit.create({
            data: {
              business_account_uuid: partnerBusinessAccountId,
              original_transaction_uuid: transactionId,
              balance: netAmountToCreateAsCredit,
              spent_amount: 0,
              status: 'PENDING',
              availability_date: settlementDate,
            }
          });
        }
      }

      // 4. Históricos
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
          // Com o dinheiro em custódia, cashback e taxa só são lançados na liberação.
          ...(holdFunds ? [] : [{
            user_item_uuid: correctUserItem.uuid,
            event_type: 'CASHBACK_RECEIVED' as const,
            amount: cashbackAmountToCreditUser,
            balance_before: correctItemBalanceBeforeCashback,
            balance_after: correctItemBalanceAfterCashback,
            related_transaction_uuid: transactionId,
          }]),
        ],
      });

      if (!holdFunds) {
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
      }

      // 5. Cria EcommerceOrder
      const order = await tx.ecommerceOrder.create({
        data: {
          uuid: ecommerceOrderUuid,
          user_info_uuid: data.user_info_uuid.uuid,
          business_info_uuid: favoredBusinessInfoId,
          transaction_uuid: transactionId,
          status: holdFunds ? 'AWAITING_STORE_CONFIRMATION' : 'PAID',
          total_items_amount: dataToSave.original_price - data.freight_amount,
          freight_amount: data.freight_amount,
          confirmation_deadline: confirmationDeadline,
          destination_address_uuid: holdFunds ? (data.cartEntity.destination_address?.uuid.uuid ?? null) : null,
        }
      });

      if (holdFunds) {
        await tx.ecommerceOrderCustody.create({
          data: {
            ecommerce_order_uuid: order.uuid,
            transaction_uuid: transactionId,
            user_item_uuid: debitedUserItemId,
            amount_held: totalAmountToDecrement,
            status: 'HELD',
          }
        });
      }

      // 6. Cria Order Items
      const orderItems = data.cartEntity.items.map(item => ({
        ecommerce_order_uuid: order.uuid,
        product_uuid: item.product.uuid.uuid,
        quantity: item.quantity,
        unit_price: item.product.price_in_cents
      }));

      await tx.ecommerceOrderItem.createMany({
        data: orderItems
      });

      // 7. Cria Delivery
      const delivery = await tx.delivery.create({
        data: {
          ecommerce_order_uuid: order.uuid,
          provider: 'TAXIMACHINE',
          status: 'PENDING',
        }
      });

      // 8. Libera o carrinho para a próxima compra: itens comprados saem (ficam só no pedido) e o frete/endereço zeram.
      await tx.cart.update({
        where: { uuid: data.cartEntity.uuid.uuid },
        data: {
          status: 'ACTIVE',
          freight_amount: null,
          freight_estimated_minutes: null,
          freight_quoted_at: null,
          destination_address_uuid: null,
        }
      });

      return {
        ecommerce_order_uuid: order.uuid,
        delivery_status: delivery.status,
        order_status: order.status,
        confirmation_deadline: order.confirmation_deadline ? order.confirmation_deadline.toISOString() : null,
      };
    });

    return result;
  }

  async setDeliveryExternalId(ecommerceOrderUuid: string, externalDeliveryId: string): Promise<void> {
    await prismaClient.delivery.update({
      where: { ecommerce_order_uuid: ecommerceOrderUuid },
      data: { external_delivery_id: externalDeliveryId },
    });
  }
}
