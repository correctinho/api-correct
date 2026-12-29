// Regras do crédito manual (docs/pagamentos/processos-manuais.md, seção 4).
export const APPROVAL_THRESHOLD_CENTS = 500_000; // acima disso (R$ 5.000,00) um segundo administrador precisa aprovar
export const MAX_AMOUNT_CENTS = 100_000_000; // R$ 1.000.000,00: trava de segurança contra erro de digitação
export const MIN_DESCRIPTION_LENGTH = 10;
export const MAX_DESCRIPTION_LENGTH = 300;
export const MANUAL_CREDIT_REASONS = ['PARTNER_PAYMENT', 'BONUS', 'ERROR_CORRECTION', 'OTHER'] as const;
export type ManualCreditReasonValue = (typeof MANUAL_CREDIT_REASONS)[number];

export const REASON_LABELS: Record<ManualCreditReasonValue, string> = {
  PARTNER_PAYMENT: 'Pagamento a parceiro',
  BONUS: 'Bonificação',
  ERROR_CORRECTION: 'Correção de erro',
  OTHER: 'Outro',
};
