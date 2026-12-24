export interface ApproveBusinessInputDto {
  uuid: string;
  admin_email: string;
  /** Quem aprova é administrador da Correct (e não operador)? Exigido para aprovar empregador. */
  approver_is_admin?: boolean;
}

export interface ApproveBusinessRepoInputDto {
  uuid: string;
  admin_email: string;
  password_hash: string;
  approver_is_admin?: boolean;
}

export interface ApproveBusinessOutputDto {
  success: boolean;
  message: string;
  temporary_password?: string;
  business_type?: string;
}
