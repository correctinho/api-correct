import { CustomError } from "../../../../../errors/custom.error";
import { IMailProvider } from "../../../../../infra/providers/MailProvider/models/IMailProvider";
import { BusinessRegistrationJWToken } from "../../../../../infra/shared/crypto/token/BusinessRegistration/jwt.token";
import { IBusinessFirstRegisterRepository } from "../../repositories/business-first-register.repository";

export class RequestAccessLinkUseCase {
    constructor(
        private repository: IBusinessFirstRegisterRepository,
        private mailProvider: IMailProvider
    ) { }

    async execute(document: string): Promise<{ message: string }> {
        const cleanDoc = String(document || '').replace(/\D/g, '');
        if (!cleanDoc) throw new CustomError("Documento é obrigatório", 400);

        const frontendUrl = process.env.REGISTRATION_FRONTEND_URL;
        const senderAddress = process.env.MAIL_ACCOUNT_NOREPLY_USER;
        if (!frontendUrl || !senderAddress) {
            throw new CustomError("Envio de e-mail não configurado", 500);
        }

        const business = await this.repository.checkBusinessStatus(cleanDoc);
        if (business) {
            const token = new BusinessRegistrationJWToken().create(business.uuid);
            // Depois do "#" o token não é enviado a servidores nem fica em logs de acesso
            const link = `${frontendUrl.replace(/\/$/, '')}/#cadastro=${business.uuid}&token=${token}`;

            try {
                await this.mailProvider.sendMail({
                    to: business.email,
                    subject: "Acompanhe seu cadastro de parceiro Correct",
                    body: `
                        <div style="font-family: sans-serif; color: #333;">
                            <p>Recebemos um pedido para acompanhar o seu cadastro de parceiro.</p>
                            <p><a href="${link}">Continuar meu cadastro</a></p>
                            <p>O link vale por 24 horas. Se não foi você que pediu, ignore este e-mail.</p>
                        </div>
                    `,
                    from: { name: "Plataforma Correct", address: senderAddress }
                });
            } catch (err) {
                console.error("[RequestAccessLink] Falha no envio do e-mail:", err);
            }
        }

        // Mesma resposta exista ou não o cadastro
        return { message: "Se houver um cadastro com este documento, enviamos o link para o e-mail informado nele." };
    }
}
