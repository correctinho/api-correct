import { CustomError } from '../../errors/custom.error';
import { newDateF } from '../../utils/date';
import { DbTx } from './money-guards';

// Regra do sistema: TODO usuário do app tem a carteira pessoal "Correct" (benefício de débito, saldo inicial 0).
// Os caminhos de cadastro passam por aqui para a regra não depender de cada tela ou importação lembrar dela.

/** Benefício "Correct": o informado no cadastro, senão o da configuração. Sem nenhum dos dois, recusa (nunca cria usuário sem carteira). */
export function resolveCorrectItemUuid(preferred?: string | null): string {
    const uuid = preferred || process.env.CORRECT_ITEM_UUID;
    if (!uuid) {
        throw new CustomError('Não foi possível criar a carteira Correct do usuário: benefício Correct não informado nem configurado (CORRECT_ITEM_UUID).', 500);
    }
    return uuid;
}

/** Garante a carteira Correct do usuário: cria se não existir, não duplica se já existir. Use dentro da transação do cadastro (a trava só vale dentro de uma). */
export async function ensureCorrectWallet(db: Pick<DbTx, 'userItem' | '$executeRaw'>, userInfoUuid: string, preferredItemUuid?: string | null): Promise<{ uuid: string }> {
    // Trava por usuário até o fim da transação: dois cadastros/importações simultâneos não criam duas carteiras.
    await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`correct-wallet:${userInfoUuid}`}))`;
    const existing = await db.userItem.findFirst({ where: { user_info_uuid: userInfoUuid, item_name: 'Correct' }, select: { uuid: true } });
    if (existing) return existing;
    return db.userItem.create({
        data: { user_info_uuid: userInfoUuid, item_uuid: resolveCorrectItemUuid(preferredItemUuid), item_name: 'Correct', balance: 0, status: 'active', created_at: newDateF(new Date()) },
        select: { uuid: true },
    });
}
