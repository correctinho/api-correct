import { IApproveBusinessRepository } from '../../domain/repositories/approve-business.repository.interface';
import { ApproveBusinessInputDto, ApproveBusinessOutputDto } from './dto/approve-business.dto';
import { IMailProvider } from '../../../../infra/providers/MailProvider/models/IMailProvider';
import { hash } from 'bcryptjs';
import { randomInt } from 'crypto';
import { assertEmail } from '../../../CorrectAdmin/correct-user.rules';

// Sem caracteres ambíguos (0/O, 1/l/I) para a senha poder ser lida e digitada sem erro.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const PASSWORD_LENGTH = 12;

// Senha temporária de 12 caracteres, gerada com fonte criptográfica, com maiúscula, minúscula e número.
export function generateTemporaryPassword(): string {
  const pick = (chars: string) => chars[randomInt(chars.length)];
  const all = UPPER + LOWER + DIGITS;
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS)];
  while (chars.length < PASSWORD_LENGTH) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export class ApproveBusinessUsecase {
  constructor(
    private readonly approveBusinessRepository: IApproveBusinessRepository,
    private readonly mailProvider: IMailProvider
  ) { }

  async execute(input: ApproveBusinessInputDto): Promise<ApproveBusinessOutputDto> {
    // Valida antes de criar qualquer coisa: o acesso é enviado por este e-mail.
    const adminEmail = assertEmail(input.admin_email);

    const temporaryPassword = generateTemporaryPassword();
    const passwordHash = await hash(temporaryPassword, 8);

    const result = await this.approveBusinessRepository.approve({
      uuid: input.uuid,
      admin_email: adminEmail,
      approver_is_admin: input.approver_is_admin,
      password_hash: passwordHash,
    });

    if (result.success) {
      // Garantimos que a senha vai para o frontend, independentemente de o e-mail funcionar ou não
      result.temporary_password = temporaryPassword;

      const businessType = String(result.business_type || '').toLowerCase();
      const isEmployer =
        businessType === 'empregador' ||
        businessType === 'empregador_comercio';

      const subject = isEmployer
        ? 'Bem-vindo à Correct - Acesso Empregador'
        : 'Conta Aprovada - Correct';

      const body = isEmployer
        ? `
            <p>Olá! Seja muito bem-vindo à rede <strong>Correct</strong>.</p>
            <p>Seu cadastro foi aprovado com sucesso! Agora você já pode realizar o seu primeiro acesso à plataforma.</p>
            <p>Para acessar, utilize os dados abaixo:</p>
            <p>URL de acesso: <a href="https://empregador.correct.com.br">https://empregador.correct.com.br</a></p>
            <p>Seu login é: <strong>${adminEmail}</strong></p>
            <p>Sua senha temporária é: <strong>${temporaryPassword}</strong></p>
            <p>Acesse o painel para cadastrar sua senha definitiva e começar a utilizar nossos serviços.</p>
          `
        : `
            <p>Parabéns por fazer parte da rede <strong>Correct</strong>! O pagamento da sua taxa de adesão foi confirmado e seus dados foram aprovados.</p>
            <p>O próximo passo é acessar o seu painel para finalizar o cadastro.</p>
            <p>Para acessar, utilize os dados abaixo:</p>
            <p>URL de acesso: <a href="https://parceiros.correct.com.br">https://parceiros.correct.com.br</a></p>
            <p>Seu login é: <strong>${adminEmail}</strong></p>
            <p>Sua senha temporária é: <strong>${temporaryPassword}</strong></p>
            <p>Acesse o painel, cadastre sua senha definitiva e comece a vender!</p>
          `;

      // Isolamos o envio de e-mail para não quebrar o fluxo principal
      if (process.env.NODE_ENV !== 'test') {
        try {
          await this.mailProvider.sendMail({
          to: adminEmail,
          subject,
          body,
          from: {
            name: 'Correct',
            address: process.env.MAIL_ACCOUNT_NOREPLY_USER
          }
        });
      } catch (emailError: any) {
        // Apenas logamos a falha do serviço de mensageria, mas não interrompemos o caso de uso
        console.error('[ApproveBusinessUsecase] Erro não impeditivo ao enviar e-mail de aprovação:', emailError.message);
      }
    }
  }

    return result;
  }
}