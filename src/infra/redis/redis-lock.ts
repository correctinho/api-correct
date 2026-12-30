import { randomUUID } from 'crypto';
import { CustomError } from '../../errors/custom.error';

const RELEASE_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface WithLockOptions {
    /** Validade da trava: se o processo morrer, ela se solta sozinha. */
    ttlSeconds?: number;
    /** Quanto esperar pela trava antes de desistir com 503. */
    waitMs?: number;
}

/**
 * Executa `fn` com exclusão mútua por chave (ex.: por usuário), usando o Redis.
 * Serve para operações do tipo "ler, decidir, criar" que não são atômicas no banco (ex.: repor o lote de tokens offline).
 * - Chave ocupada: espera até `waitMs`; se não conseguir, responde 503 para o app tentar de novo.
 * - Redis indisponível: executa sem trava (registra no log). Use só onde a falta da trava não cria dinheiro nem quebra
 *   regra de saldo (ex.: tokens offline: no pior caso sobram tokens ativos a mais, e cada cobrança continua passando
 *   pelas travas atômicas do pagamento). Para PIN e saldo, use falha fechada.
 */
export async function withRedisLock<T>(key: string, fn: () => Promise<T>, opts: WithLockOptions = {}): Promise<T> {
    const { ttlSeconds = 30, waitMs = 10_000 } = opts;
    const lockKey = `lock:${key}`;
    const owner = randomUUID();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const redis = require('./redis.client').default;

    let acquired = false;
    try {
        const deadline = Date.now() + waitMs;
        for (;;) {
            const ok = await redis.set(lockKey, owner, 'EX', ttlSeconds, 'NX');
            if (ok === 'OK') { acquired = true; break; }
            if (Date.now() >= deadline) {
                throw new CustomError('Sistema ocupado com outra operação da sua conta. Tente novamente em instantes.', 503);
            }
            await new Promise((r) => setTimeout(r, 50 + Math.floor(Math.random() * 50)));
        }
    } catch (err) {
        if (err instanceof CustomError) throw err;
        console.error(`[withRedisLock] Redis indisponível, executando sem trava (${key}):`, err);
    }

    try {
        return await fn();
    } finally {
        if (acquired) {
            try { await redis.eval(RELEASE_SCRIPT, 1, lockKey, owner); } catch (err) { console.error('[withRedisLock] falha ao soltar a trava:', err); }
        }
    }
}
