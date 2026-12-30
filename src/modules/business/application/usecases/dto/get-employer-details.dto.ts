export interface EmployerBenefitDto {
  item_uuid: string;
  name: string;
  category?: string;
  cycle_end_day: number | null;
  reference_value: number;
}

export interface GetEmployerDetailsOutputDto {
  uuid: string;
  fantasy_name: string;
  corporate_reason: string;
  document: string;
  email: string;
  phone_1: string;
  phone_2: string;
  payroll_closing_day: number;
  txt_delivery_day: number;
  invoice_due_days: number; // prazo da fatura (dias após o fechamento do ciclo)
  postpaid_suspended: boolean; // compras novas do pós-pago suspensas pela Correct
  postpaid_suspended_at: Date | null;
  postpaid_suspended_reason: string | null;
  colaborators_number: number;
  classification: string;
  status: string;
  address: {
    line1?: string | null;
    line2?: string | null;
    line3?: string | null;
    postal_code: string;
    neighborhood?: string | null;
    city?: string | null;
    state?: string | null;
    country?: string | null;
  } | null;
  benefits: EmployerBenefitDto[];
}
