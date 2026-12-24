import { IMailProvider, ISendMailDTO } from './models/IMailProvider';
import { FakeMailProvider } from './implementations/FakeMailProvider';
import { TitanMailProvider } from './implementations/TitanMailProvider';

/**
 * Escolhe a cada envio: MAIL_PROVIDER=fake usa o simulado (nunca em produção); senão, o Titan.
 * O Titan é criado só no primeiro uso real, porque o construtor dele falha sem MAIL_HOST.
 */
export class MailProviderSelector implements IMailProvider {
    private titan?: TitanMailProvider;
    private readonly fake = new FakeMailProvider();

    sendMail(data: ISendMailDTO): Promise<void> {
        if (process.env.MAIL_PROVIDER === 'fake' && process.env.NODE_ENV !== 'production') return this.fake.sendMail(data);
        this.titan ??= new TitanMailProvider();
        return this.titan.sendMail(data);
    }
}
