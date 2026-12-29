import { EmployerInvoiceProof } from '@prisma/client';
import { prismaClient } from '../../../../../../infra/databases/prisma.config';
import { IInvoiceProofsRepository, InvoiceForProof } from '../../../../domain/interfaces/invoice-proofs-repository.interface';

export class InvoiceProofsPrismaRepository implements IInvoiceProofsRepository {
  async findInvoice(uuid: string): Promise<InvoiceForProof | null> {
    const inv = await prismaClient.employerInvoice.findUnique({
      where: { uuid },
      select: { uuid: true, business_info_uuid: true, reference_month: true, status: true, BusinessInfo: { select: { fantasy_name: true } } },
    });
    if (!inv) return null;
    return { uuid: inv.uuid, business_info_uuid: inv.business_info_uuid, reference_month: inv.reference_month, status: inv.status, fantasy_name: inv.BusinessInfo?.fantasy_name || 'Empresa' };
  }

  countPending(invoiceUuid: string): Promise<number> {
    return prismaClient.employerInvoiceProof.count({ where: { invoice_uuid: invoiceUuid, status: 'PENDING' } });
  }

  async createIfUnderLimit(data: any, limit: number): Promise<EmployerInvoiceProof | null> {
    return prismaClient.$transaction(async (tx) => {
      // Trava por fatura até o fim da transação: duas requisições simultâneas contam e criam uma de cada vez.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${data.invoice_uuid}))`;
      const pending = await tx.employerInvoiceProof.count({ where: { invoice_uuid: data.invoice_uuid, status: 'PENDING' } });
      if (pending >= limit) return null;
      return tx.employerInvoiceProof.create({ data });
    });
  }

  listByInvoice(invoiceUuid: string): Promise<EmployerInvoiceProof[]> {
    return prismaClient.employerInvoiceProof.findMany({ where: { invoice_uuid: invoiceUuid }, orderBy: { created_at: 'desc' } });
  }

  findProof(uuid: string) {
    return prismaClient.employerInvoiceProof.findUnique({
      where: { uuid },
      include: { Invoice: { select: { status: true, reference_month: true, business_info_uuid: true } } },
    });
  }

  async rejectPending(uuid: string, adminUuid: string, reason: string, now: Date): Promise<boolean> {
    const r = await prismaClient.employerInvoiceProof.updateMany({
      where: { uuid, status: 'PENDING' },
      data: { status: 'REJECTED', reviewed_by: adminUuid, reviewed_at: now, reject_reason: reason },
    });
    return r.count === 1;
  }

  async findFinanceEmails(businessInfoUuid: string): Promise<string[]> {
    const users = await prismaClient.businessUser.findMany({
      where: {
        business_info_uuid: businessInfoUuid,
        status: 'active',
        email: { not: null },
        OR: [{ is_admin: true }, { permissions: { hasSome: ['finances', 'all'] } }],
      },
      select: { email: true },
    });
    return users.map((u) => u.email!);
  }
}
