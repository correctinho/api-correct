import { ICronJob } from '../../../infra/cron/ICronJob';
import { prismaClient } from '../../../infra/databases/prisma.config';
import { PostpaidRolloverUsecase } from '../../Company/BusinessItemsDetails/usecases/BusinessPostPaidItemsManagement/postpaid-rollover/postpaid-rollover.usecase';
import { TransactionOrderPrismaRepository } from '../../Payments/Transactions/repositories/implementations/transaction-order-prisma.repository';
import { createInvoiceWithLines, findInvoiceableSales, InvoiceLineData } from '../../../infra/databases/employer-invoice';
import { computeInvoiceCycle, InvoiceCycle } from '../../Invoices/domain/invoice-cycle';
import { newDateF } from '../../../utils/date';

export class GenerateEmployerInvoicesJob implements ICronJob {
  name = 'GenerateEmployerInvoicesJob';
  // Executa diariamente às 06:00 UTC (02:00 em Campo Grande UTC-4, 03:00 em Brasília UTC-3)
  // Garantindo que a meia-noite já passou em todos os estados do Brasil
  schedule = '0 6 * * *';

  // `now` existe para os testes poderem fixar o dia da execução.
  async execute(now: Date = new Date()): Promise<void> {
    console.log(`[${this.name}] Iniciando job de fechamento de faturas e rollover de ciclo pós-pago...`);

    try {
      // Busca todas as configurações de benefícios pós-pago ativas
      const details = await prismaClient.employerItemDetails.findMany({
        where: {
          is_active: true,
          cycle_end_day: { not: null },
          cycle_start_day: { not: null },
          Item: {
            item_category: 'pos_pago'
          }
        },
        include: {
          BusinessInfo: true,
          Item: true
        }
      });

      console.log(`[${this.name}] Encontrados ${details.length} benefícios pós-pago ativos para verificação.`);

      // 1. Descobre quais benefícios fecharam o ciclo ontem (no fuso de cada empresa) e agrupa por empresa + ciclo.
      //    Uma empresa com mais de um benefício pós-pago no mesmo ciclo recebe UMA fatura com a soma de todos.
      type Group = { businessInfoUuid: string; companyName: string; cycle: InvoiceCycle; details: typeof details };
      const groups = new Map<string, Group>();
      for (const detail of details) {
        try {
          const timezone = (detail.BusinessInfo as any).timezone || 'America/Campo_Grande';
          const cycle = computeInvoiceCycle(now, timezone, detail.cycle_start_day!, detail.cycle_end_day!, (detail.BusinessInfo as any).invoice_due_days);
          if (!cycle) continue;
          const key = `${detail.business_info_uuid}|${cycle.start.toISOString()}|${cycle.end.toISOString()}`;
          const group = groups.get(key) ?? { businessInfoUuid: detail.business_info_uuid, companyName: detail.BusinessInfo.fantasy_name, cycle, details: [] as typeof details };
          group.details.push(detail);
          groups.set(key, group);
        } catch (error: any) {
          console.error(`[${this.name}] Falha ao calcular o ciclo do benefício ${detail.uuid}:`, error.message);
        }
      }

      let generatedCount = 0;
      let rolloverCount = 0;

      for (const group of groups.values()) {
        const { cycle } = group;
        try {
          console.log(`[${this.name}] Processando fechamento de ciclo para ${group.companyName} (${group.details.map((d) => d.Item.name).join(', ')}).`);

          // 2. Junta as vendas de todos os benefícios do grupo, com a MESMA regra da tela de consumo do RH.
          //    As vendas guardam a data como texto no horário de Brasília; os limites do ciclo vão no mesmo formato.
          const lines: InvoiceLineData[] = [];
          for (const detail of group.details) {
            lines.push(...await findInvoiceableSales(prismaClient, group.businessInfoUuid, detail.item_uuid, newDateF(cycle.start), newDateF(cycle.end)));
          }

          // Se a fatura deste ciclo já existia, a renovação de limite deste ciclo também já foi feita: não repete.
          let invoiceAlreadyExisted = false;

          // 3. Cria a fatura com a "foto" das vendas (uma linha por venda) se houver consumo e ela ainda não existir.
          if (lines.length > 0) {
            const result = await createInvoiceWithLines(prismaClient, {
              business_info_uuid: group.businessInfoUuid,
              reference_month: cycle.referenceMonth,
              cycle_start_date: cycle.start,
              cycle_end_date: cycle.end,
              due_date: cycle.due,
            }, lines);
            if (result.created) {
              generatedCount++;
              console.log(`[${this.name}] Fatura gerada para ${group.companyName} - ${result.lineCount} vendas, total R$ ${(result.totalAmount / 100).toFixed(2)}.`);
            } else {
              invoiceAlreadyExisted = result.invoiceUuid !== null;
              console.log(`[${this.name}] Fatura de ${cycle.referenceMonth} para ${group.companyName} já existe ou não há venda nova a cobrar. Pulando criação.`);
            }
          } else {
            console.log(`[${this.name}] Sem consumo no ciclo para ${group.companyName}.`);
          }

          // 4. RENOVAÇÃO DE LIMITE AUTOMÁTICA DOS COLABORADORES (de cada benefício do grupo)
          if (invoiceAlreadyExisted) continue;
          for (const detail of group.details) {
            try {
              const txRepository = new TransactionOrderPrismaRepository();
              const rolloverUsecase = new PostpaidRolloverUsecase(txRepository);

              const rolloverResult = await rolloverUsecase.execute({
                employer_item_details_uuid: detail.uuid
              });

              if (rolloverResult.total_users_updated > 0) {
                rolloverCount++;
                console.log(`[${this.name}] Limites renovados para ${rolloverResult.total_users_updated} colaboradores da empresa ${group.companyName}.`);
              }
            } catch (rolloverErr: any) {
              console.error(`[${this.name}] Falha ao renovar limites do benefício ${detail.uuid}:`, rolloverErr.message);
            }
          }
        } catch (error: any) {
          console.error(`[${this.name}] Falha ao processar a empresa ${group.companyName}:`, error.message);
        }
      }

      console.log(`[${this.name}] Finalizado. ${generatedCount} faturas criadas e ${rolloverCount} benefícios tiveram limites renovados.`);
    } catch (error: any) {
      console.error(`[${this.name}] Erro geral no Job:`, error.message);
    }
  }
}

export const generateEmployerInvoicesJob = new GenerateEmployerInvoicesJob();
