export interface InputListTransactionsDto {
  page?: number;
  limit?: number;
  status?: string;
  start_date?: string | Date;
  end_date?: string | Date;
  search?: string;
  partner_name?: string;
}

export interface TransactionSummaryDto {
  uuid: string;
  amount: number;
  net_price: number;
  partner_net_amount: number | null; // repasse real ao parceiro (null quando não há crédito imediato)
  platform_fee: number;
  cashback: number; // NOVO: Cashback adicionado na tabela
  transaction_type: string;
  status: string;
  created_at: string;
  paid_at?: string | null;
  favored_business_info_uuid?: string | null;
  favored_business_name?: string | null;
}

export interface OutputListTransactionsDto {
  data: TransactionSummaryDto[];
  meta: {
    total_records: number;
    current_page: number;
    total_pages: number;
    // NOVO: Estrutura completa para renderizar os 4 cards no Frontend Admin
    financial_summary: {
      total_amount: number;
      total_net_price: number;
      total_partner_net: number;
      total_platform_fee: number;
      total_cashback: number;
    };
  };
}