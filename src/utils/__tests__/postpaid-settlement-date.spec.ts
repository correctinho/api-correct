import { calculatePostPaidCycleSettlementDateAsDate } from '../date';

// Meses começam em 0 no construtor de Date. Meio-dia evita efeitos de fuso.
const day = (year: number, month: number, date: number) => new Date(year, month - 1, date, 12);

describe('calculatePostPaidCycleSettlementDateAsDate', () => {
    it.each([
        // compra, dia de corte, repasse esperado
        [day(2027, 2, 10), 19, day(2027, 4, 25)],
        [day(2027, 2, 19), 19, day(2027, 4, 25)],
        [day(2027, 2, 20), 19, day(2027, 5, 25)],
        // datas de fim de mês, em que o mês de destino é mais curto
        [day(2027, 1, 31), 19, day(2027, 4, 25)],
        [day(2027, 3, 31), 19, day(2027, 6, 25)],
        [day(2027, 8, 31), 19, day(2027, 11, 25)],
        [day(2027, 11, 30), 19, day(2028, 2, 25)],
        [day(2027, 12, 31), 31, day(2028, 2, 25)],
    ])('compra em %s com corte no dia %i', (purchase, cutoff, expected) => {
        const result = calculatePostPaidCycleSettlementDateAsDate(purchase, cutoff);

        expected.setHours(0, 0, 0, 0);
        expect(result).toEqual(expected);
    });
});
