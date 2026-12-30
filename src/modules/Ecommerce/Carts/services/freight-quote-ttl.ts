/** Minutos de validade da cotação de frete (FREIGHT_QUOTE_TTL_MINUTES, padrão 15). Valor inválido volta ao padrão. */
export function freightQuoteTtlMinutes(): number {
    const n = parseInt(process.env.FREIGHT_QUOTE_TTL_MINUTES || '', 10);
    return Number.isFinite(n) && n > 0 ? n : 15;
}
