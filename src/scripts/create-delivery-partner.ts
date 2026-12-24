/**
 * Cadastra a empresa de entregas (ex.: Muralha) como parceiro diferenciado e cria a conta que recebe o frete.
 *
 * Uso (banco local):
 *   npm run seed:delivery-partner -- --document 12345678000195 --name "Muralha Entregas" --email contato@muralha.com \
 *       --phone 67999990000 --postal-code 79000000 --line1 "Rua X" --line2 100 --neighborhood Centro --city "Campo Grande" --state MS
 *
 * Em banco que não seja local é preciso acrescentar --allow-remote (confira o banco impresso antes).
 * Pode ser repetido: se o CNPJ já existe, só confirma a marcação e a conta e mostra o uuid.
 * Ao final imprime MURALHA_ACCOUNT_UUID para colocar no .env da API.
 */
import { prismaClient } from '../infra/databases/prisma.config';

export interface DeliveryPartnerInput {
    document: string;
    name: string;
    email: string;
    phone: string;
    postal_code: string;
    line1: string;
    line2: string;
    neighborhood: string;
    city: string;
    state: string;
}

export interface DeliveryPartnerResult {
    business_info_uuid: string;
    business_account_uuid: string;
    created: boolean;
}

export async function createDeliveryPartner(input: DeliveryPartnerInput): Promise<DeliveryPartnerResult> {
    const document = input.document.replace(/\D/g, '');
    if (document.length !== 14) throw new Error('Informe o CNPJ com 14 dígitos.');
    const missing = (['name', 'email', 'phone', 'postal_code', 'line1', 'line2', 'neighborhood', 'city', 'state'] as const).filter((k) => !input[k]?.trim());
    if (missing.length) throw new Error(`Campos obrigatórios ausentes: ${missing.join(', ')}`);

    const now = new Date().toISOString();
    return prismaClient.$transaction(async (tx) => {
        let business = await tx.businessInfo.findUnique({ where: { document } });
        let created = false;

        if (!business) {
            const address = await tx.address.create({
                data: {
                    line1: input.line1, line2: input.line2, line3: 'S/C', neighborhood: input.neighborhood,
                    city: input.city, state: input.state.toUpperCase(), postal_code: input.postal_code.replace(/\D/g, ''),
                    country: 'Brasil', created_at: now,
                },
            });
            business = await tx.businessInfo.create({
                data: {
                    address_uuid: address.uuid, document, fantasy_name: input.name, corporate_reason: input.name,
                    classification: 'A', colaborators_number: 1, status: 'active', phone_1: input.phone, email: input.email,
                    business_type: 'comercio', is_delivery_provider: true, approved_at: now, created_at: now,
                },
            });
            created = true;
        } else if (!business.is_delivery_provider) {
            business = await tx.businessInfo.update({ where: { uuid: business.uuid }, data: { is_delivery_provider: true } });
        }

        let account = await tx.businessAccount.findFirst({ where: { business_info_uuid: business.uuid } });
        if (!account) {
            account = await tx.businessAccount.create({ data: { business_info_uuid: business.uuid, balance: 0, status: 'active', created_at: now } });
        }
        return { business_info_uuid: business.uuid, business_account_uuid: account.uuid, created };
    });
}

function arg(name: string): string {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? String(process.argv[i + 1] ?? '') : '';
}

async function main() {
    const dbUrl = process.env.DATABASE_URL || '';
    const host = (dbUrl.match(/@([^:/?]+)/) || [])[1] || 'desconhecido';
    const isLocal = ['localhost', '127.0.0.1', 'postgresdb'].includes(host);
    console.log(`Banco de dados: ${host}${isLocal ? ' (local)' : ' (NÃO é local)'}`);
    if (!isLocal && !process.argv.includes('--allow-remote')) {
        throw new Error('O banco não é local. Se for isso mesmo, repita o comando com --allow-remote.');
    }

    const result = await createDeliveryPartner({
        document: arg('document'), name: arg('name'), email: arg('email'), phone: arg('phone'),
        postal_code: arg('postal-code'), line1: arg('line1'), line2: arg('line2'),
        neighborhood: arg('neighborhood'), city: arg('city'), state: arg('state'),
    });
    console.log(result.created ? 'Empresa de entregas criada.' : 'Empresa já existia; conferida.');
    console.log(`MURALHA_ACCOUNT_UUID=${result.business_account_uuid}`);
}

if (require.main === module) {
    main().then(() => process.exit(0)).catch((err) => { console.error('Erro:', err.message); process.exit(1); });
}
