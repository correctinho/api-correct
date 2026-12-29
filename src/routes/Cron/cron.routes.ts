import { Router, Request, Response } from 'express';
import { ensureCronSecret } from '../../infra/shared/middlewares/ensureCronSecret';
import { expireSubscriptionsJob, processGracePeriodJob } from '../../modules/CronJobs/Subscriptions';
import { markOverdueInvoicesJob } from '../../modules/CronJobs/Invoices/MarkOverdueInvoicesJob';
import { generateEmployerInvoicesJob } from '../../modules/CronJobs/Invoices/GenerateInvoicesJob';
import { cancelAbandonedPOSTransactionsJob } from '../../modules/CronJobs/Transactions';
import { expireEcommerceOrdersJob } from '../../modules/CronJobs/Ecommerce';
import { releasePartnerCreditsJob } from '../../modules/CronJobs/Payments';
import { logger } from '../../infra/logger/winston.logger';

const cronRouter = Router();

// Aplica autenticação por chave secreta em todas as rotas de cron
cronRouter.use('/cron', ensureCronSecret);

// 1. Job: Expirar assinaturas vencidas de usuários do app
cronRouter.post('/cron/subscriptions/expire', async (req: Request, res: Response) => {
    const startTime = Date.now();
    logger.info('[HTTP Cron] Disparando ExpireSubscriptionsJob...');

    try {
        await expireSubscriptionsJob.execute();
        const duration = Date.now() - startTime;
        logger.info(`[HTTP Cron] ✅ ExpireSubscriptionsJob concluído em ${duration}ms`);

        return res.status(200).json({
            success: true,
            job: expireSubscriptionsJob.name,
            duration_ms: duration,
            timestamp: new Date().toISOString()
        });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${expireSubscriptionsJob.name}:`, error);
        return res.status(500).json({
            success: false,
            job: expireSubscriptionsJob.name,
            error: error?.message || 'Erro interno ao executar ExpireSubscriptionsJob',
            timestamp: new Date().toISOString()
        });
    }
});

// 2. Job: Processar cancelamentos agendados de UserItems (Fim de Ciclo / Grace Period)
cronRouter.post('/cron/subscriptions/grace-period', async (req: Request, res: Response) => {
    const startTime = Date.now();
    logger.info('[HTTP Cron] Disparando ProcessGracePeriodJob...');

    try {
        await processGracePeriodJob.execute();
        const duration = Date.now() - startTime;
        logger.info(`[HTTP Cron] ✅ ProcessGracePeriodJob concluído em ${duration}ms`);

        return res.status(200).json({
            success: true,
            job: processGracePeriodJob.name,
            duration_ms: duration,
            timestamp: new Date().toISOString()
        });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${processGracePeriodJob.name}:`, error);
        return res.status(500).json({
            success: false,
            job: processGracePeriodJob.name,
            error: error?.message || 'Erro interno ao executar ProcessGracePeriodJob',
            timestamp: new Date().toISOString()
        });
    }
});

// 3. Job: Fechamento de faturas e rollover de ciclo pós-pago de empresas
cronRouter.post('/cron/invoices/generate', async (req: Request, res: Response) => {
    const startTime = Date.now();
    logger.info('[HTTP Cron] Disparando GenerateEmployerInvoicesJob...');

    try {
        await generateEmployerInvoicesJob.execute();
        const duration = Date.now() - startTime;
        logger.info(`[HTTP Cron] ✅ GenerateEmployerInvoicesJob concluído em ${duration}ms`);

        return res.status(200).json({
            success: true,
            job: generateEmployerInvoicesJob.name,
            duration_ms: duration,
            timestamp: new Date().toISOString()
        });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${generateEmployerInvoicesJob.name}:`, error);
        return res.status(500).json({
            success: false,
            job: generateEmployerInvoicesJob.name,
            error: error?.message || 'Erro interno ao executar GenerateEmployerInvoicesJob',
            timestamp: new Date().toISOString()
        });
    }
});

// 4. Job: Cancelar transações POS pendentes abandonadas
cronRouter.post('/cron/transactions/cancel-abandoned', async (req: Request, res: Response) => {
    const startTime = Date.now();
    const minutesQuery = req.query.minutes ? parseInt(req.query.minutes as string, 10) : undefined;
    const thresholdMinutes = minutesQuery && !isNaN(minutesQuery) && minutesQuery > 0 ? minutesQuery : 30;

    logger.info(`[HTTP Cron] Disparando CancelAbandonedPOSTransactionsJob com limite de ${thresholdMinutes} min...`);

    try {
        const { cancelledCount, cutoffDate } = await cancelAbandonedPOSTransactionsJob.execute(thresholdMinutes);
        const duration = Date.now() - startTime;
        logger.info(`[HTTP Cron] ✅ CancelAbandonedPOSTransactionsJob concluído em ${duration}ms (${cancelledCount} canceladas)`);

        return res.status(200).json({
            success: true,
            job: cancelAbandonedPOSTransactionsJob.name,
            cancelled_count: cancelledCount,
            cutoff_date: cutoffDate,
            threshold_minutes: thresholdMinutes,
            duration_ms: duration,
            timestamp: new Date().toISOString()
        });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${cancelAbandonedPOSTransactionsJob.name}:`, error);
        return res.status(500).json({
            success: false,
            job: cancelAbandonedPOSTransactionsJob.name,
            error: error?.message || 'Erro interno ao executar CancelAbandonedPOSTransactionsJob',
            timestamp: new Date().toISOString()
        });
    }
});

// 5. Job de Lote Diário (Opcional - roda todos os jobs diários em sequência)
cronRouter.post('/cron/run-all-daily', async (req: Request, res: Response) => {
    const startTime = Date.now();
    logger.info('[HTTP Cron] Disparando lote diário de todos os jobs...');

    const results: Array<{ job: string; success: boolean; duration_ms: number; error?: string; details?: any }> = [];

    // Job 1
    const t1 = Date.now();
    try {
        await expireSubscriptionsJob.execute();
        results.push({ job: expireSubscriptionsJob.name, success: true, duration_ms: Date.now() - t1 });
    } catch (err: any) {
        results.push({ job: expireSubscriptionsJob.name, success: false, duration_ms: Date.now() - t1, error: err?.message });
    }

    // Job 2
    const t2 = Date.now();
    try {
        await processGracePeriodJob.execute();
        results.push({ job: processGracePeriodJob.name, success: true, duration_ms: Date.now() - t2 });
    } catch (err: any) {
        results.push({ job: processGracePeriodJob.name, success: false, duration_ms: Date.now() - t2, error: err?.message });
    }

    // Job 3
    const t3 = Date.now();
    try {
        await generateEmployerInvoicesJob.execute();
        results.push({ job: generateEmployerInvoicesJob.name, success: true, duration_ms: Date.now() - t3 });
    } catch (err: any) {
        results.push({ job: generateEmployerInvoicesJob.name, success: false, duration_ms: Date.now() - t3, error: err?.message });
    }

    // Job 3.5: marca como vencidas as faturas em aberto (depois da geração de faturas)
    const t35 = Date.now();
    try {
        const overdueRes = await markOverdueInvoicesJob.execute();
        results.push({ job: markOverdueInvoicesJob.name, success: true, duration_ms: Date.now() - t35, details: overdueRes });
    } catch (err: any) {
        results.push({ job: markOverdueInvoicesJob.name, success: false, duration_ms: Date.now() - t35, error: err?.message });
    }

    // Job 4
    const t4 = Date.now();
    try {
        const job4Res = await cancelAbandonedPOSTransactionsJob.execute(30);
        results.push({ job: cancelAbandonedPOSTransactionsJob.name, success: true, duration_ms: Date.now() - t4, details: { cancelled_count: job4Res.cancelledCount } });
    } catch (err: any) {
        results.push({ job: cancelAbandonedPOSTransactionsJob.name, success: false, duration_ms: Date.now() - t4, error: err?.message });
    }

    const totalDuration = Date.now() - startTime;
    const hasFailures = results.some(r => !r.success);

    return res.status(hasFailures ? 207 : 200).json({
        success: !hasFailures,
        total_duration_ms: totalDuration,
        results,
        timestamp: new Date().toISOString()
    });
});

// Job: expirar pedidos de entrega (prazo de 10 min da loja e corrida sem entregador). Chamar a cada minuto.
cronRouter.post('/cron/ecommerce/expire-orders', async (req: Request, res: Response) => {
    const startTime = Date.now();
    try {
        const result = await expireEcommerceOrdersJob.execute();
        return res.status(200).json({ success: true, job: expireEcommerceOrdersJob.name, result, duration_ms: Date.now() - startTime, timestamp: new Date().toISOString() });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${expireEcommerceOrdersJob.name}:`, error);
        return res.status(500).json({ success: false, job: expireEcommerceOrdersJob.name, error: error?.message || 'Erro interno', timestamp: new Date().toISOString() });
    }
});

// Job: liberar para o saldo da loja os créditos (pós-pago/B2B) cuja data de acerto chegou. Chamar 1 vez por dia.
cronRouter.post('/cron/payments/release-partner-credits', async (req: Request, res: Response) => {
    const startTime = Date.now();
    try {
        const result = await releasePartnerCreditsJob.execute();
        return res.status(200).json({ success: true, job: releasePartnerCreditsJob.name, result, duration_ms: Date.now() - startTime, timestamp: new Date().toISOString() });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${releasePartnerCreditsJob.name}:`, error);
        return res.status(500).json({ success: false, job: releasePartnerCreditsJob.name, error: error?.message || 'Erro interno', timestamp: new Date().toISOString() });
    }
});

// Job: marcar como vencidas as faturas de empregador em aberto cujo vencimento passou (e avisar os admins). Chamar 1 vez por dia, depois de /cron/invoices/generate.
cronRouter.post('/cron/invoices/mark-overdue', async (req: Request, res: Response) => {
    const startTime = Date.now();
    try {
        const result = await markOverdueInvoicesJob.execute();
        return res.status(200).json({ success: true, job: markOverdueInvoicesJob.name, result, duration_ms: Date.now() - startTime, timestamp: new Date().toISOString() });
    } catch (error: any) {
        logger.error(`[HTTP Cron] ❌ Erro ao executar ${markOverdueInvoicesJob.name}:`, error);
        return res.status(500).json({ success: false, job: markOverdueInvoicesJob.name, error: error?.message || 'Erro interno', timestamp: new Date().toISOString() });
    }
});

export { cronRouter };
