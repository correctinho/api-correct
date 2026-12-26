export interface InputProcessCartPaymentDTO {
  cart_uuid: string;
  payment_method_uuid: string; // O UserItem selecionado
  appUserInfoID: string;
  appUserUUID: string;
  incoming_pin: string; // PIN digitado pelo usuário
  existing_pin: string | null; // hash do PIN guardado (vem do login)
}

export interface OutputProcessCartPaymentDTO {
  ecommerce_order_uuid: string;
  transaction_uuid: string;
  delivery_status: string;
  order_status: string;
  confirmation_deadline: string | null; // prazo da loja para confirmar (só pedidos com entrega)
}
