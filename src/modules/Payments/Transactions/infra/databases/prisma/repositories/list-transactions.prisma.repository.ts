import { prismaClient } from '../../../../../../../infra/databases/prisma.config';
import { IListTransactionsRepository } from '../../../../domain/repositories/list-transactions.repository.interface';
import { InputListTransactionsDto } from '../../../../application/usecases/dto/list-transactions.dto';

// Tipos de transação em que existe repasse a um parceiro (vendas).
export const PARTNER_SALE_TYPES = ['POS_PAYMENT', 'POS_OFFLINE_PAYMENT', 'ECOMMERCE_PAYMENT'] as const;

export class ListTransactionsPrismaRepository implements IListTransactionsRepository {
  async findAllPaginated(filters: InputListTransactionsDto): Promise<{
    transactions: any[],
    total: number,
    aggregates: any // NOVO: Devolvemos o objeto inteiro com todas as somas
  }> {
    const { page = 1, limit = 20, status, start_date, end_date, search, partner_name } = filters;

    const skip = (Number(page) - 1) * Number(limit);
    const take = Number(limit);

    const where: any = {};

    if (status) {
      where.status = status;
    }

    if (start_date || end_date) {
      where.created_at = {};
      if (start_date) {
        let dateFilter = start_date instanceof Date ? start_date.toISOString() : start_date;
        where.created_at.gte = dateFilter;
      }
      if (end_date) {
        let dateFilter = end_date instanceof Date ? end_date.toISOString() : end_date;
        if (typeof end_date === 'string' && end_date.length === 10) {
          dateFilter = `${end_date}T23:59:59.999Z`;
        }
        where.created_at.lte = dateFilter;
      }
    }

    if (search && search.trim() !== '') {
      where.uuid = { contains: search };
    }
    if (partner_name && partner_name.trim() !== '') {
      where.BusinessInfo = {
        fantasy_name: { contains: partner_name, mode: 'insensitive' }
      };
    }

    // Os totais dos cartões consideram só transações concluídas (success).
    // Transações canceladas, pendentes ou falhas não movimentaram dinheiro.
    const whereConcluidas = { ...where, status: 'success' as const };
    const semResultado = !!status && status !== 'success';

    const [transactions, total, aggregateData, partnerNetData] = await Promise.all([
      prismaClient.transactions.findMany({
        where,
        skip,
        take,
        orderBy: { created_at: 'desc' },
        include: {
          BusinessInfo: {
            select: {
              fantasy_name: true,
            }
          }
        }
      }),
      prismaClient.transactions.count({ where }),
      semResultado
        ? Promise.resolve({ _sum: {} as any })
        : prismaClient.transactions.aggregate({
            where: whereConcluidas,
            _sum: {
              original_price: true,
              net_price: true,
              platform_net_fee_amount: true,
              cashback: true,
            }
          }),
      // Repasse a parceiros: só vendas concluídas (nas recargas o valor é do empregador)
      semResultado
        ? Promise.resolve({ _sum: {} as any })
        : prismaClient.transactions.aggregate({
            where: { ...whereConcluidas, transaction_type: { in: [...PARTNER_SALE_TYPES] } },
            _sum: { partner_credit_amount: true },
          }),
    ]);

    // Repasse ao parceiro: valor creditado ao parceiro (partner_credit_amount).
    // Fica nulo quando não há repasse a parceiro (recargas, adesões).
    const transactionsWithPartnerNet = transactions.map((t: any) => ({
      ...t,
      partner_net_amount: (PARTNER_SALE_TYPES as readonly string[]).includes(t.transaction_type) ? t.partner_credit_amount : null,
    }));

    // Retorna os dados completos de agregação para o UseCase mapear
    return {
      transactions: transactionsWithPartnerNet,
      total,
      aggregates: {
        total_original_price_cents: Number(aggregateData._sum.original_price || 0),
        total_net_price_cents: Number(aggregateData._sum.net_price || 0),
        total_platform_fee_cents: Number(aggregateData._sum.platform_net_fee_amount || 0),
        total_cashback_cents: Number(aggregateData._sum.cashback || 0),
        total_partner_net_cents: Number(partnerNetData._sum.partner_credit_amount || 0),
      }
    };
  }
}
