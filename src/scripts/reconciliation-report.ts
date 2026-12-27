/**
 * Relatório de conciliação (SOMENTE LEITURA, não altera nada).
 *
 * Uso (banco local):  npm run report:reconciliation
 * Saída em JSON:      npm run report:reconciliation -- --json
 * Em banco que não seja local é preciso acrescentar --allow-remote (confira o banco impresso antes).
 * Termina com código 1 se achar algum ERRO.
 */
import { prismaClient } from '../infra/databases/prisma.config';
import { formatReport, runReconciliation } from '../modules/Payments/Reconciliation/reconciliation-report';

function databaseHost(): string {
    try {
        return new URL(process.env.DATABASE_URL || '').host || '(desconhecido)';
    } catch {
        return '(desconhecido)';
    }
}

async function main() {
    const host = databaseHost();
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host);
    console.log(`Banco: ${host}${isLocal ? ' (local)' : ' (REMOTO)'}`);
    if (!isLocal && !process.argv.includes('--allow-remote')) {
        console.error('Banco remoto: confira o banco acima e rode de novo com --allow-remote (o relatório só lê, não altera).');
        process.exit(2);
    }
    const findings = await runReconciliation();
    if (process.argv.includes('--json')) console.log(JSON.stringify(findings, null, 2));
    else console.log(formatReport(findings));
    const errors = findings.filter((f) => f.severity === 'erro' && f.count > 0).length;
    console.log(`\n${errors === 0 ? 'Nenhum ERRO encontrado.' : `${errors} verificação(ões) com ERRO.`}`);
    await prismaClient.$disconnect();
    process.exit(errors === 0 ? 0 : 1);
}

main().catch(async (e) => {
    console.error(e);
    await prismaClient.$disconnect();
    process.exit(3);
});
