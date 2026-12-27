import { CustomError } from '../../errors/custom.error';
import type { IRedisCacheRepository } from '../redis/redis-cache.repository';

export interface PinHasher {
    compare(plain: string, hash: string): Promise<boolean>;
}

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCK_SECONDS = 15 * 60;

/**
 * Limita as tentativas de PIN (ou da senha usada para trocar o PIN) por usuário.
 *
 * - Cada tentativa é contada ANTES da conferência, com INCR atômico no Redis: mesmo que o atacante dispare
 *   centenas de requisições ao mesmo tempo, só as 5 primeiras chegam a conferir o PIN.
 * - Depois de 5 erros o usuário fica bloqueado por 15 minutos (a contagem expira sozinha); tentativas bloqueadas
 *   não estendem o prazo. Acertar o PIN zera a contagem.
 * - Todos os fluxos de pagamento usam o mesmo escopo ("transaction"), então errar em um conta para todos.
 * - Se o Redis estiver fora do ar a verificação FALHA FECHADA (503): sem contador, o PIN poderia ser adivinhado sem limite.
 */
export class PinAttemptGuard {
    constructor(private readonly redisFactory: () => IRedisCacheRepository) { }

    /** Zera a contagem (ex.: depois de o usuário provar a identidade com a senha e trocar o PIN). */
    async reset(scope: string, userUuid: string): Promise<void> {
        try {
            await this.redisFactory().del(`pin_attempts:${scope}:${userUuid}`);
        } catch (err) {
            console.error('[PinAttemptGuard] reset falhou:', err);
        }
    }

    /** Resolve sem erro se o PIN confere. Bloqueado: 429. PIN errado: o erro devolvido por `onInvalid(tentativasRestantes)`. */
    async verify(
        scope: string,
        userUuid: string,
        incomingPin: string,
        pinHash: string,
        hasher: PinHasher,
        onInvalid: (remainingAttempts: number) => CustomError
    ): Promise<void> {
        const key = `pin_attempts:${scope}:${userUuid}`;
        let attempt: number;
        let redis: IRedisCacheRepository;

        try {
            redis = this.redisFactory();
            attempt = await redis.incr(key);
        } catch (err) {
            console.error('[PinAttemptGuard] Redis indisponível, verificação de PIN recusada:', err);
            throw new CustomError('Não foi possível validar o PIN agora. Tente novamente em instantes.', 503);
        }

        if (attempt > MAX_PIN_ATTEMPTS) {
            throw new CustomError(
                `PIN bloqueado por excesso de tentativas. Tente novamente em ${Math.ceil(PIN_LOCK_SECONDS / 60)} minutos.`,
                429
            );
        }

        // Se só o expire falhar a tentativa continua contada; a próxima renova o prazo.
        try { await redis.expire(key, PIN_LOCK_SECONDS); } catch (err) { console.error('[PinAttemptGuard] expire falhou:', err); }

        const valid = await hasher.compare(String(incomingPin), pinHash);
        if (valid) {
            try { await redis.del(key); } catch { /* a contagem expira sozinha */ }
            return;
        }

        throw onInvalid(Math.max(MAX_PIN_ATTEMPTS - attempt, 0));
    }
}

/** Texto padrão para somar à mensagem de PIN inválido. */
export function remainingAttemptsText(remaining: number): string {
    if (remaining <= 0) return ' Seu PIN foi bloqueado por 15 minutos.';
    return remaining === 1 ? ' Resta 1 tentativa.' : ` Restam ${remaining} tentativas.`;
}

// Instância usada pela aplicação. O Redis só é carregado no primeiro uso (testes unitários não precisam dele).
export const pinAttemptGuard = new PinAttemptGuard(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { RedisCacheRepository } = require('../redis/redis-cache.repository');
    return new RedisCacheRepository();
});
