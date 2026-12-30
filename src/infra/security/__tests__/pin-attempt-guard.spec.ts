import { CustomError } from '../../../errors/custom.error';
import { MAX_PIN_ATTEMPTS, PIN_LOCK_SECONDS, PinAttemptGuard, remainingAttemptsText } from '../pin-attempt-guard';

class FakeRedis {
    store = new Map<string, number>();
    ttl = new Map<string, number>();
    expireCalls: Array<[string, number]> = [];
    async incr(key: string) { const v = (this.store.get(key) ?? 0) + 1; this.store.set(key, v); return v; }
    async expire(key: string, s: number) { this.ttl.set(key, s); this.expireCalls.push([key, s]); }
    async del(key: string) { this.store.delete(key); this.ttl.delete(key); }
    async get(key: string) { return this.store.has(key) ? String(this.store.get(key)) : null; }
    async set() { /* não usado */ }
}

const hasher = { compare: jest.fn(async (plain: string, hash: string) => hash === `hash:${plain}`) };
const wrong = (remaining: number) => new CustomError(`inválido${remainingAttemptsText(remaining)}`, 403);

describe('PinAttemptGuard', () => {
    let redis: FakeRedis;
    let guard: PinAttemptGuard;
    const verify = (pin: string, user = 'u1', scope = 'transaction') => guard.verify(scope, user, pin, 'hash:1234', hasher, wrong);

    beforeEach(() => {
        redis = new FakeRedis();
        guard = new PinAttemptGuard(() => redis as any);
        hasher.compare.mockClear();
    });

    it('PIN correto passa e zera a contagem', async () => {
        await expect(verify('0000')).rejects.toMatchObject({ statusCode: 403 });
        await expect(verify('1234')).resolves.toBeUndefined();
        expect(redis.store.size).toBe(0);
    });

    it('informa quantas tentativas restam e bloqueia na quinta falha seguinte', async () => {
        const messages: string[] = [];
        for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) {
            await verify('0000').catch((e) => messages.push(e.message));
        }
        expect(messages[0]).toContain('Restam 4 tentativas');
        expect(messages[3]).toContain('Resta 1 tentativa');
        expect(messages[4]).toContain('bloqueado');
        await expect(verify('0000')).rejects.toMatchObject({ statusCode: 429 });
    });

    it('depois do bloqueio nem o PIN correto passa, e a conferência do PIN nem é feita', async () => {
        for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) await verify('0000').catch(() => undefined);
        hasher.compare.mockClear();
        await expect(verify('1234')).rejects.toMatchObject({ statusCode: 429 });
        expect(hasher.compare).not.toHaveBeenCalled();
    });

    it('tentativas bloqueadas não estendem o prazo do bloqueio', async () => {
        for (let i = 0; i < MAX_PIN_ATTEMPTS; i++) await verify('0000').catch(() => undefined);
        const callsBefore = redis.expireCalls.length;
        for (let i = 0; i < 10; i++) await verify('0000').catch(() => undefined);
        expect(redis.expireCalls.length).toBe(callsBefore);
        expect(redis.expireCalls[0][1]).toBe(PIN_LOCK_SECONDS);
    });

    it('requisições simultâneas: só as primeiras 5 conferem o PIN, mesmo que uma delas acerte', async () => {
        const pins = Array.from({ length: 30 }, (_, i) => (i === 17 ? '1234' : '0000'));
        const results = await Promise.allSettled(pins.map((p) => verify(p)));
        expect(hasher.compare.mock.calls.length).toBeLessThanOrEqual(MAX_PIN_ATTEMPTS);
        const locked = results.filter((r) => r.status === 'rejected' && (r.reason as any).statusCode === 429);
        expect(locked.length).toBeGreaterThanOrEqual(30 - MAX_PIN_ATTEMPTS);
    });

    it('cada usuário e cada escopo têm a sua própria contagem', async () => {
        for (let i = 0; i < MAX_PIN_ATTEMPTS + 1; i++) await verify('0000', 'u1').catch(() => undefined);
        await expect(verify('1234', 'u1')).rejects.toMatchObject({ statusCode: 429 });
        await expect(verify('1234', 'u2')).resolves.toBeUndefined();
        await expect(verify('1234', 'u1', 'pin-change')).resolves.toBeUndefined();
    });

    it('Redis fora do ar: recusa (503) e nem confere o PIN, para não permitir tentativas sem limite', async () => {
        const broken = { incr: async () => { throw new Error('redis down'); }, expire: async () => undefined, del: async () => undefined };
        const g = new PinAttemptGuard(() => broken as any);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        hasher.compare.mockClear();
        await expect(g.verify('transaction', 'u1', '1234', 'hash:1234', hasher, wrong)).rejects.toMatchObject({ statusCode: 503 });
        expect(hasher.compare).not.toHaveBeenCalled();
        (console.error as jest.Mock).mockRestore();
    });

    it('se só o expire falhar, a tentativa continua contada e o PIN é conferido', async () => {
        redis.expire = async () => { throw new Error('conexão caiu'); };
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        await expect(verify('0000')).rejects.toMatchObject({ statusCode: 403 });
        expect(redis.store.get('pin_attempts:transaction:u1')).toBe(1);
        (console.error as jest.Mock).mockRestore();
    });

    it('reset zera a contagem de um usuário bloqueado', async () => {
        for (let i = 0; i < MAX_PIN_ATTEMPTS + 1; i++) await verify('0000').catch(() => undefined);
        await guard.reset('transaction', 'u1');
        await expect(verify('1234')).resolves.toBeUndefined();
    });
});
