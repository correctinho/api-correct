// Regras do saque da carteira Correct (docs/pagamentos/processos-manuais.md, seção 3).
export const MIN_WITHDRAWAL_CENTS = 1_000; // R$ 10,00
export const MAX_WITHDRAWAL_CENTS = 100_000; // R$ 1.000,00 por saque
export const MAX_DAILY_WITHDRAWAL_CENTS = 200_000; // R$ 2.000,00 por dia (pedidos não recusados/cancelados)
export const PAYOUT_BUSINESS_DAYS = 2;
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000; // Brasília = UTC-3 (sem horário de verão desde 2019)
const BUSINESS_END_HOUR = 18; // depois das 18h o pedido conta a partir do próximo dia útil

const toBrt = (d: Date) => new Date(d.getTime() - BRT_OFFSET_MS);
const fromBrt = (d: Date) => new Date(d.getTime() + BRT_OFFSET_MS);
const isWeekend = (brt: Date) => brt.getUTCDay() === 0 || brt.getUTCDay() === 6;

/** Início (00:00 de Brasília) do dia do instante informado, como instante UTC. */
export function startOfDayBrt(now: Date): Date {
  const b = toBrt(now);
  b.setUTCHours(0, 0, 0, 0);
  return fromBrt(b);
}

/**
 * Prazo para o pagamento: 2 dias úteis. Pedido feito em fim de semana ou depois das 18h conta a partir do próximo dia útil.
 * Feriados não são considerados (o prazo mostrado ao usuário é uma estimativa; o financeiro paga o quanto antes).
 */
export function payoutDueAt(requestedAt: Date): Date {
  const b = toBrt(requestedAt);
  if (isWeekend(b) || b.getUTCHours() >= BUSINESS_END_HOUR) {
    do { b.setUTCDate(b.getUTCDate() + 1); } while (isWeekend(b));
    b.setUTCHours(0, 0, 0, 0);
  }
  let left = PAYOUT_BUSINESS_DAYS;
  while (left > 0) {
    b.setUTCDate(b.getUTCDate() + 1);
    if (!isWeekend(b)) left -= 1;
  }
  b.setUTCHours(BUSINESS_END_HOUR, 0, 0, 0);
  return fromBrt(b);
}

export type PixKeyType = 'CPF' | 'EMAIL' | 'PHONE' | 'RANDOM';
export const PIX_KEY_TYPES: PixKeyType[] = ['CPF', 'EMAIL', 'PHONE', 'RANDOM'];

/** Valida o formato da chave e devolve a forma normalizada, ou null se for inválida. A chave CPF tem de ser a do próprio usuário. */
export function normalizePixKey(type: string, key: string, userCpf: string): string | null {
  const raw = (key ?? '').toString().trim();
  switch (type) {
    case 'CPF': {
      const digits = raw.replace(/\D/g, '');
      return digits.length === 11 && digits === (userCpf ?? '').replace(/\D/g, '') ? digits : null;
    }
    case 'EMAIL':
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw) && raw.length <= 77 ? raw.toLowerCase() : null;
    case 'PHONE': {
      const digits = raw.replace(/\D/g, '');
      return digits.length >= 11 && digits.length <= 13 ? `+${digits.startsWith('55') ? digits : '55' + digits}` : null;
    }
    case 'RANDOM':
      return /^[0-9a-fA-F]{8}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{4}-?[0-9a-fA-F]{12}$/.test(raw) ? raw.toLowerCase() : null;
    default:
      return null;
  }
}
