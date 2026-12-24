import { IMailProvider, ISendMailDTO } from '../models/IMailProvider';

/** E-mail simulado para testes (MAIL_PROVIDER=fake): guarda o que seria enviado, sem usar SMTP. */
export class FakeMailProvider implements IMailProvider {
    static sent: ISendMailDTO[] = [];
    static reset(): void { this.sent = []; }
    static to(address: string): ISendMailDTO[] { return this.sent.filter((m) => m.to === address); }

    async sendMail(data: ISendMailDTO): Promise<void> {
        FakeMailProvider.sent.push(data);
    }
}
