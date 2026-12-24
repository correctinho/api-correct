import { CreateDeliveryInput, CreateDeliveryOutput, IDeliveryProvider, QuoteDeliveryInput, QuoteDeliveryOutput } from '../../../modules/Ecommerce/Deliveries/IDeliveryProvider';

/**
 * Machine simulada, para desenvolvimento e testes (DELIVERY_PROVIDER=fake).
 * Não faz nenhuma chamada externa. Guarda as chamadas recebidas para os testes conferirem.
 */
export class FakeDeliveryProvider implements IDeliveryProvider {
    static createCalls: CreateDeliveryInput[] = [];
    static cancelCalls: string[] = [];
    static failCreate = false;
    static failCancel = false;
    private static counter = 800000;

    static reset(): void {
        this.createCalls = [];
        this.cancelCalls = [];
        this.failCreate = false;
        this.failCancel = false;
    }

    async quoteDelivery(_input: QuoteDeliveryInput): Promise<QuoteDeliveryOutput> {
        return { priceInCents: 800, estimatedMinutes: 25, estimatedKm: 4.2 };
    }

    async createDelivery(input: CreateDeliveryInput): Promise<CreateDeliveryOutput> {
        if (FakeDeliveryProvider.failCreate) throw new Error('Falha simulada ao abrir a corrida.');
        FakeDeliveryProvider.createCalls.push(input);
        return { externalDeliveryId: String(++FakeDeliveryProvider.counter) };
    }

    async cancelDelivery(externalDeliveryId: string): Promise<void> {
        if (FakeDeliveryProvider.failCancel) throw new Error('Falha simulada ao cancelar a corrida.');
        FakeDeliveryProvider.cancelCalls.push(externalDeliveryId);
    }
}
