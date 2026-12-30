import { CustomError } from "../../../../../../errors/custom.error";
import { prismaClient } from "../../../../../../infra/databases/prisma.config";
import { IInvoicesRepository, InvoiceWithLines } from "../../../../domain/interfaces/invoices-repository.interface";
import { ListInvoicesInputDTO } from "../../../../application/dtos/list-invoices.dto";
import { EmployerInvoice, InvoiceStatus } from "@prisma/client";

export class InvoicesPrismaRepository implements IInvoicesRepository {
  async findWithLinesById(uuid: string): Promise<InvoiceWithLines | null> {
    return prismaClient.employerInvoice.findUnique({
      where: { uuid },
      include: {
        BusinessInfo: { select: { fantasy_name: true, document: true, timezone: true } },
        Lines: { orderBy: [{ employee_name: 'asc' }, { sold_at: 'asc' }, { uuid: 'asc' }] },
      },
    });
  }

  async listInvoices(filters: ListInvoicesInputDTO): Promise<{ data: any[]; count: number }> {
    const { page, limit, status, business_info_uuid, reference_month, search } = filters;

    const skip = (page - 1) * limit;

    const where: any = {};

    if (search) {
      where.BusinessInfo = {
        fantasy_name: { contains: search, mode: 'insensitive' }
      };
    }

    if (status) {
      where.status = status as InvoiceStatus;
    }

    if (business_info_uuid) {
      where.business_info_uuid = business_info_uuid;
    }

    if (reference_month) {
      where.reference_month = reference_month;
    }

    const [data, count] = await prismaClient.$transaction([
      prismaClient.employerInvoice.findMany({
        where,
        skip,
        take: limit,
        include: {
          BusinessInfo: {
            select: {
              fantasy_name: true,
              timezone: true,
            },
          },
          Proofs: { select: { status: true, reject_reason: true, reviewed_at: true }, orderBy: { created_at: 'desc' } },
        },
        orderBy: {
          created_at: "desc",
        },
      }),
      prismaClient.employerInvoice.count({ where }),
    ]);

    return { data, count };
  }

  async findInvoiceById(uuid: string): Promise<EmployerInvoice | null> {
    return prismaClient.employerInvoice.findUnique({
      where: { uuid },
    });
  }

  async setInvoiceDueDate(uuid: string, dueDate: Date, status: 'PENDING' | 'OVERDUE'): Promise<EmployerInvoice | null> {
    const updated = await prismaClient.employerInvoice.updateMany({
      where: { uuid, status: { in: [InvoiceStatus.PENDING, InvoiceStatus.OVERDUE] } },
      data: { due_date: dueDate, status },
    });
    if (updated.count === 0) return null;
    return prismaClient.employerInvoice.findUniqueOrThrow({ where: { uuid } });
  }

  async findCompanyForInvoicing(businessInfoUuid: string) {
    return prismaClient.businessInfo.findUnique({
      where: { uuid: businessInfoUuid },
      select: { uuid: true, timezone: true, invoice_due_days: true, business_type: true },
    });
  }

  async setCompanyInvoiceDueDays(businessInfoUuid: string, days: number): Promise<void> {
    await prismaClient.businessInfo.update({ where: { uuid: businessInfoUuid }, data: { invoice_due_days: days } });
  }

  async setPostpaidSuspension(businessInfoUuid: string, suspension: { at: Date; reason: string; by: string } | null): Promise<void> {
    await prismaClient.businessInfo.update({
      where: { uuid: businessInfoUuid },
      data: suspension
        ? { postpaid_suspended_at: suspension.at, postpaid_suspended_reason: suspension.reason, postpaid_suspended_by: suspension.by }
        : { postpaid_suspended_at: null, postpaid_suspended_reason: null, postpaid_suspended_by: null },
    });
  }

  async findCompanySuspension(businessInfoUuid: string) {
    return prismaClient.businessInfo.findUnique({ where: { uuid: businessInfoUuid }, select: { business_type: true, postpaid_suspended_at: true } });
  }

  async getCompanyInvoiceAlert(businessInfoUuid: string) {
    const [agg, company] = await Promise.all([
      prismaClient.employerInvoice.aggregate({
        where: { business_info_uuid: businessInfoUuid, status: { in: [InvoiceStatus.PENDING, InvoiceStatus.OVERDUE] }, due_date: { lt: new Date() } },
        _count: { _all: true },
        _sum: { total_amount: true },
        _min: { due_date: true },
      }),
      prismaClient.businessInfo.findUnique({ where: { uuid: businessInfoUuid }, select: { timezone: true, postpaid_suspended_at: true } }),
    ]);
    return {
      overdue_count: agg._count._all,
      overdue_amount_cents: agg._sum.total_amount ?? 0,
      oldest_due_date: agg._min.due_date ?? null,
      timezone: company?.timezone || 'America/Campo_Grande',
      postpaid_suspended_at: company?.postpaid_suspended_at ?? null,
    };
  }

  async payInvoice(uuid: string, adminUuid?: string): Promise<EmployerInvoice> {
    return prismaClient.$transaction(async (tx) => {
      const now = new Date();
      // Condicional: só faturas pendentes ou vencidas viram pagas (cancelada e já paga não), mesmo com cliques simultâneos.
      const updated = await tx.employerInvoice.updateMany({
        where: { uuid, status: { in: [InvoiceStatus.PENDING, InvoiceStatus.OVERDUE] } },
        data: { status: InvoiceStatus.PAID, paid_at: now, paid_confirmed_by: adminUuid ?? null },
      });
      if (updated.count === 0) {
        throw new CustomError('Esta fatura não pode ser marcada como paga (já paga ou cancelada).', 400);
      }
      // Os comprovantes que estavam em conferência passam a "aprovados" junto com o pagamento.
      await tx.employerInvoiceProof.updateMany({
        where: { invoice_uuid: uuid, status: 'PENDING' },
        data: { status: 'APPROVED', reviewed_by: adminUuid ?? null, reviewed_at: now },
      });
      return tx.employerInvoice.findUniqueOrThrow({ where: { uuid } });
    });
  }
}

