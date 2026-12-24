import { CreateDeliveryInput, CreateDeliveryOutput, IDeliveryProvider, QuoteDeliveryInput, QuoteDeliveryOutput } from '../../../modules/Ecommerce/Deliveries/IDeliveryProvider';
import { FakeDeliveryProvider } from './FakeDeliveryProvider';
import { TaxiMachineProvider } from './TaxiMachineProvider/TaxiMachineProvider';

/**
 * Escolhe o provedor de entregas a cada chamada: DELIVERY_PROVIDER=fake usa a Machine simulada;
 * qualquer outro valor (ou vazio) usa a Machine real. Lido a cada chamada para que os testes possam trocar.
 */
export class DeliveryProviderSelector implements IDeliveryProvider {
    private readonly real = new TaxiMachineProvider();
    private readonly fake = new FakeDeliveryProvider();

    private current(): IDeliveryProvider {
        // A Machine simulada nunca é usada em produção, mesmo que a variável seja copiada por engano.
        const useFake = process.env.DELIVERY_PROVIDER === 'fake' && process.env.NODE_ENV !== 'production';
        return useFake ? this.fake : this.real;
    }

    quoteDelivery(input: QuoteDeliveryInput): Promise<QuoteDeliveryOutput> { return this.current().quoteDelivery(input); }
    createDelivery(input: CreateDeliveryInput): Promise<CreateDeliveryOutput> { return this.current().createDelivery(input); }
    cancelDelivery(externalDeliveryId: string): Promise<void> { return this.current().cancelDelivery(externalDeliveryId); }
}
