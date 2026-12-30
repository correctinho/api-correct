import { expireSubscriptionsJob, processGracePeriodJob } from '../../modules/CronJobs/Subscriptions';
import { generateEmployerInvoicesJob } from '../../modules/CronJobs/Invoices/GenerateInvoicesJob';
import { markOverdueInvoicesJob } from '../../modules/CronJobs/Invoices/MarkOverdueInvoicesJob';
import { expireEcommerceOrdersJob } from '../../modules/CronJobs/Ecommerce';
import { releasePartnerCreditsJob } from '../../modules/CronJobs/Payments';
import { prismaClient } from '../databases/prisma.config';
import { CronManager } from './CronManager'; // Ajuste o caminho

// Importe as implementações concretas dos seus jobs

export function setupCronJobs(): void {
  // Se estiver em ambiente de teste, talvez queira pular os crons
  if (process.env.NODE_ENV === 'test') {
      console.log('[CronManager] Pulando inicialização de jobs em ambiente de teste.');
      return;
  }

  const cronManager = new CronManager();

  console.log('[CronManager] Configurando jobs agendados...');

  // --- REGISTRO DOS JOBS ---

  // Job 1: Expirar Assinaturas Vencidas de usúarios de aplicativo
  cronManager.registerJob(expireSubscriptionsJob);

  // Job 1.5: Processar cancelamentos agendados de UserItems (Fim de Ciclo)
  cronManager.registerJob(processGracePeriodJob);

  // Job 2: Geração de faturas para empregadores (Billing loop)
  cronManager.registerJob(generateEmployerInvoicesJob);
  // Job 2.5: Marcar como vencidas as faturas em aberto cujo vencimento passou e avisar os administradores
  cronManager.registerJob(markOverdueInvoicesJob);
  // Job 3: Expirar pedidos de entrega (prazo da loja e corrida sem entregador)
  cronManager.registerJob(expireEcommerceOrdersJob);
  // Job 4: Liberar para o saldo da loja os créditos cuja data de acerto chegou
  cronManager.registerJob(releasePartnerCreditsJob);
  // const sendEmailJob = new SendEmailJob(mailProvider);
  // cronManager.registerJob(sendEmailJob);

  // --- INÍCIO DO AGENDAMENTO ---
  cronManager.startAll();
}