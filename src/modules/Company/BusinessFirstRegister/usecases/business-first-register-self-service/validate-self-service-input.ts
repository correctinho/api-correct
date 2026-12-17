import { CustomError } from "../../../../../errors/custom.error";
import { DocumentValidator } from "../../../../../utils/document-validation";
import { InputBusinessFirstRegisterDTO } from "../business-first-register/dto/business-first-register.dto";

const BRAZILIAN_STATES = [
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'
];

const onlyDigits = (value: unknown) => String(value ?? '').replace(/\D/g, '');
const countLetters = (value: unknown) => (String(value ?? '').match(/\p{L}/gu) || []).length;

/**
 * Regras do cadastro público (sem login). Os cadastros feitos pelo admin Correct
 * não passam por aqui. Devolve os dados com documentos apenas em dígitos.
 */
export function validateSelfServiceInput(data: InputBusinessFirstRegisterDTO): InputBusinessFirstRegisterDTO {
  const isCompany = data.business_type === 'comercio';
  if (!isCompany && data.business_type !== 'autonomo_comercio') {
    throw new CustomError("Tipo de negócio inválido", 400);
  }

  const validator = new DocumentValidator();
  const document = isCompany ? validator.cnpj(data.document) : validator.validator(data.document);

  let legal_representative_cpf = data.legal_representative_cpf;
  if (isCompany && !legal_representative_cpf) {
    throw new CustomError("CPF do responsável é obrigatório", 400);
  }
  if (legal_representative_cpf) {
    legal_representative_cpf = validator.validator(legal_representative_cpf);
  }
  if (isCompany && countLetters(data.legal_representative_name) < 3) {
    throw new CustomError("Nome do responsável inválido", 400);
  }
  if (countLetters(data.corporate_reason) < 3) {
    throw new CustomError("Razão social ou nome completo inválido", 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email || '')) {
    throw new CustomError("E-mail inválido", 400);
  }

  const phone = onlyDigits(data.phone_1);
  // DDD vai de 11 a 99 e nenhum começa com zero
  if (!/^[1-9][1-9]\d{8,9}$/.test(phone) || /^(\d)\1+$/.test(phone)) {
    throw new CustomError("Telefone inválido", 400);
  }

  const postalCode = onlyDigits(data.postal_code);
  if (postalCode.length !== 8 || /^(\d)\1+$/.test(postalCode)) {
    throw new CustomError("CEP inválido", 400);
  }
  if (!BRAZILIAN_STATES.includes(String(data.state).toUpperCase())) {
    throw new CustomError("Estado inválido", 400);
  }
  if (!/\d|^\s*s\/?n\s*$/i.test(data.line2 || '')) {
    throw new CustomError("Número do endereço inválido (use S/N se não houver)", 400);
  }

  if (!data.partnerConfig) {
    throw new CustomError("Configuração do parceiro é obrigatória", 400);
  }
  const programs = data.partnerConfig.selected_programs;
  if (programs !== undefined && !Array.isArray(programs)) {
    throw new CustomError("Lista de programas inválida", 400);
  }

  return { ...data, document, legal_representative_cpf, state: data.state.toUpperCase() };
}
