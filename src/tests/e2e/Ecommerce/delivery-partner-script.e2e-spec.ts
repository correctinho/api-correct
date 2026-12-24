import { prismaClient } from '../../../infra/databases/prisma.config';
import { createDeliveryPartner } from '../../../scripts/create-delivery-partner';
import { CompanyDataPrismaRepository } from '../../../modules/Company/CompanyData/repositories/implementations/prisma/company-data-prisma.repository';
import { createTestBusinessInfo } from '../helpers/test-factories';

/** Cadastro da empresa de entregas (Muralha) e sua exclusão da lista de lojas do app. */
describe('E2E - Cadastro da empresa de entregas (parceiro diferenciado)', () => {
    const CNPJ = '11222333000181';
    const city = `Cidade Entregas ${Date.now()}`;
    const input = {
        document: '11.222.333/0001-81', name: 'Muralha Teste', email: `muralha-${Date.now()}@teste.com`, phone: '67999990000',
        postal_code: '79000-000', line1: 'Rua das Entregas', line2: '10', neighborhood: 'Centro', city, state: 'ms',
    };
    let normalBusinessId: string;
    let normalAddressId: string;

    afterAll(async () => {
        const muralha = await prismaClient.businessInfo.findUnique({ where: { document: CNPJ } });
        if (muralha) {
            await prismaClient.businessAccount.deleteMany({ where: { business_info_uuid: muralha.uuid } });
            await prismaClient.businessInfo.delete({ where: { uuid: muralha.uuid } });
            await prismaClient.address.deleteMany({ where: { uuid: muralha.address_uuid } });
        }
        if (normalBusinessId) {
            await prismaClient.businessInfo.deleteMany({ where: { uuid: normalBusinessId } });
            await prismaClient.address.deleteMany({ where: { uuid: normalAddressId } });
        }
    });

    it('cria a empresa marcada como de entregas, ativa, com conta zerada', async () => {
        const result = await createDeliveryPartner(input);
        expect(result.created).toBe(true);

        const business = await prismaClient.businessInfo.findUnique({ where: { uuid: result.business_info_uuid }, include: { Address: true } });
        expect(business).toMatchObject({ document: CNPJ, status: 'active', is_delivery_provider: true, business_type: 'comercio' });
        expect(business!.Address).toMatchObject({ state: 'MS', postal_code: '79000000' });
        const account = await prismaClient.businessAccount.findUnique({ where: { uuid: result.business_account_uuid } });
        expect(account).toMatchObject({ balance: 0, status: 'active', business_info_uuid: result.business_info_uuid });
    });

    it('rodar de novo não duplica: devolve a mesma conta', async () => {
        const first = await createDeliveryPartner(input);
        const second = await createDeliveryPartner(input);
        expect(second).toMatchObject({ created: false, business_account_uuid: first.business_account_uuid });
        expect(await prismaClient.businessAccount.count({ where: { business_info_uuid: first.business_info_uuid } })).toBe(1);
        expect(await prismaClient.businessInfo.count({ where: { document: CNPJ } })).toBe(1);
    });

    it('recusa CNPJ sem 14 dígitos e campos faltando', async () => {
        await expect(createDeliveryPartner({ ...input, document: '123' })).rejects.toThrow('14 dígitos');
        await expect(createDeliveryPartner({ ...input, document: '99888777000166', city: '' })).rejects.toThrow('city');
        expect(await prismaClient.businessInfo.count({ where: { document: '99888777000166' } })).toBe(0);
    });

    it('a lista de lojas do app mostra a loja comum e não mostra a empresa de entregas', async () => {
        const normal = await createTestBusinessInfo({ status: 'active' });
        normalBusinessId = normal.uuid;
        normalAddressId = normal.address_uuid;
        await prismaClient.address.update({ where: { uuid: normal.address_uuid }, data: { city } });

        const list = await new CompanyDataPrismaRepository().findPartnersByAppUser(city, 1, 50);
        const ids = (list as any[]).map((p) => p.uuid);
        const muralha = await prismaClient.businessInfo.findUnique({ where: { document: CNPJ } });
        expect(ids).toContain(normalBusinessId);
        expect(ids).not.toContain(muralha!.uuid);
    });
});
