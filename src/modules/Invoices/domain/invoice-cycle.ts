import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

export interface InvoiceCycle {
    /** Primeiro instante do ciclo (00:00:00 do dia de início, no fuso da empresa). */
    start: Date;
    /** Último instante do ciclo (23:59:59.999 do dia de fechamento, no fuso da empresa). */
    end: Date;
    /** Vencimento (referência interna): fim do dia que fica `dueDays` dias corridos após o fechamento, no fuso da empresa. */
    due: Date;
    referenceMonth: string; // "MM/AAAA" do mês em que o ciclo fechou
}

const pad = (n: number) => String(n).padStart(2, '0');
const daysIn = (year: number, month1: number) => new Date(Date.UTC(year, month1, 0)).getUTCDate();

/**
 * Calcula o ciclo que fechou "ontem" no fuso da empresa, ou null se nenhum ciclo fechou ontem.
 * Independe do fuso do servidor: as datas são montadas no fuso da empresa e convertidas para instantes.
 */
export const DEFAULT_INVOICE_DUE_DAYS = 5;

export function computeInvoiceCycle(now: Date, timezone: string, cycleStartDay: number, cycleEndDay: number, dueDays: number = DEFAULT_INVOICE_DUE_DAYS): InvoiceCycle | null {
    // Data de hoje no fuso da empresa (AAAA-MM-DD) e a de ontem.
    const [ty, tm, td] = formatInTimeZone(now, timezone, 'yyyy-MM-dd').split('-').map(Number);
    const yesterday = new Date(Date.UTC(ty, tm - 1, td - 1));
    const endYear = yesterday.getUTCFullYear();
    const endMonth = yesterday.getUTCMonth() + 1; // 1 a 12
    const endDay = yesterday.getUTCDate();

    // O ciclo fecha no dia configurado, ou no último dia do mês quando o dia configurado não existe nesse mês (ex.: 31 em abril).
    const isLastDay = endDay === daysIn(endYear, endMonth);
    const didCycleEndYesterday = cycleEndDay === endDay || (isLastDay && cycleEndDay >= endDay);
    if (!didCycleEndYesterday) return null;

    // Início: no mesmo mês do fechamento, ou no mês anterior quando o dia de início é maior que o de fim (ex.: dia 5 a dia 4).
    let startYear = endYear;
    let startMonth = endMonth;
    if (cycleStartDay > cycleEndDay) {
        const prev = new Date(Date.UTC(endYear, endMonth - 2, 1));
        startYear = prev.getUTCFullYear();
        startMonth = prev.getUTCMonth() + 1;
    }
    const startDay = Math.min(cycleStartDay, daysIn(startYear, startMonth));

    const start = fromZonedTime(`${startYear}-${pad(startMonth)}-${pad(startDay)}T00:00:00.000`, timezone);
    const end = fromZonedTime(`${endYear}-${pad(endMonth)}-${pad(endDay)}T23:59:59.999`, timezone);
    // Vencimento: fim do dia (fechamento + dueDays). Prazo inválido (negativo ou não inteiro) cai no padrão.
    const days = Number.isInteger(dueDays) && dueDays >= 0 ? dueDays : DEFAULT_INVOICE_DUE_DAYS;
    const dueDay = new Date(Date.UTC(endYear, endMonth - 1, endDay + days));
    const due = fromZonedTime(`${dueDay.getUTCFullYear()}-${pad(dueDay.getUTCMonth() + 1)}-${pad(dueDay.getUTCDate())}T23:59:59.999`, timezone);

    return { start, end, due, referenceMonth: `${pad(endMonth)}/${endYear}` };
}
