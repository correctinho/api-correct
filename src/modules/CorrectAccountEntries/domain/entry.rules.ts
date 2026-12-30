// Regras dos lançamentos manuais na conta da Correct (docs/pagamentos/mapa-fluxos-de-dinheiro.md, seção 18).
export const MAX_AMOUNT_CENTS = 100_000_000; // R$ 1.000.000,00: trava contra erro de digitação
export const MIN_DESCRIPTION_LENGTH = 10;
export const MAX_DESCRIPTION_LENGTH = 300;

export const EXPENSE_REASONS = ['BANK_FEE', 'TAX', 'SERVICE_COST', 'OTHER_EXPENSE'] as const;
export const ENTRY_REASONS = ['EXTERNAL_DEPOSIT', 'BANK_YIELD', 'BANK_REFUND', 'OTHER_ENTRY'] as const;
export type EntryDirection = 'EXPENSE' | 'ENTRY';

export const REASON_LABELS: Record<string, string> = {
  BANK_FEE: 'Tarifa bancária', TAX: 'Imposto', SERVICE_COST: 'Custo de serviço/fornecedor', OTHER_EXPENSE: 'Outra saída',
  EXTERNAL_DEPOSIT: 'Depósito fora do sistema', BANK_YIELD: 'Rendimento', BANK_REFUND: 'Devolução do banco', OTHER_ENTRY: 'Outra entrada',
};

export const reasonsOf = (direction: EntryDirection): readonly string[] => (direction === 'EXPENSE' ? EXPENSE_REASONS : ENTRY_REASONS);
