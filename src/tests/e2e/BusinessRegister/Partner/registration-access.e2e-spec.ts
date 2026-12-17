import request from 'supertest';
import jwt from 'jsonwebtoken';
import { createHmac } from 'crypto';
import { v4 as uuidV4 } from 'uuid';
import { prismaClient } from '../../../../infra/databases/prisma.config';
import { app } from '../../../../app';
import { TitanMailProvider } from '../../../../infra/providers/MailProvider/implementations/TitanMailProvider';
import { SicrediPixProvider } from '../../../../infra/providers/PixProvider/implementations/sicredi/sicredi-pix.provider';
import { BusinessRegistrationJWToken } from '../../../../infra/shared/crypto/token/BusinessRegistration/jwt.token';
import { createTestBusinessInfo } from '../../helpers/test-factories';

// Nenhum e-mail nem cobrança sai destes testes
jest.mock('../../../../infra/providers/MailProvider/implementations/TitanMailProvider');
jest.mock('../../../../infra/providers/PixProvider/implementations/sicredi/sicredi-pix.provider');

describe('E2E - Partner registration access', () => {
    const businessId = uuidV4();
    const otherBusinessId = uuidV4();
    const companyUserId = uuidV4();
    const otherCompanyUserId = uuidV4();
    // Os limites ficam no Redis entre execuções: documentos e IPs são sorteados
    const randomDigits = () => Math.floor(Math.random() * 1e14).toString().padStart(14, '0');
    const document = randomDigits();
    const unknownDocument = randomDigits();
    const email = 'dono.e2e@teste.com';
    let token: string;
    let otherToken: string;
    let companyToken: string;
    let otherCompanyToken: string;

    let requestCount = 0;
    const randomOctet = `${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const nextIp = () => `10.${randomOctet}.${++requestCount}`;
    const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });
    const sendMail = () => TitanMailProvider.prototype.sendMail as jest.Mock;

    const createCompanyToken = (userId: string) => {
        const secret = createHmac('sha256', process.env.SECRET_KEY_TOKEN_COMPANY_ADMIN || '').digest('base64');
        return jwt.sign({}, secret, { subject: userId, expiresIn: '1h' });
    };

    beforeAll(async () => {
        process.env.SECRET_KEY_TOKEN_BUSINESS_REGISTRATION = 'e2e-registration-secret';
        process.env.REGISTRATION_FRONTEND_URL = 'http://credenciamento.test';
        process.env.MAIL_ACCOUNT_NOREPLY_USER = 'noreply@teste.com';
        process.env.SICREDI_PIX_KEY = 'chave-e2e';

        await createTestBusinessInfo({ uuid: businessId, document, email, corporate_reason: 'Loja Acesso LTDA' });
        await createTestBusinessInfo({ uuid: otherBusinessId });
        // O contrato é montado a partir das taxas da configuração do parceiro
        await prismaClient.partnerConfig.create({
            data: {
                uuid: uuidV4(), business_info_uuid: businessId, main_branch: uuidV4(), partner_category: ['comercio'],
                items_uuid: [], use_marketing: true, use_market_place: false, admin_tax: 100, marketing_tax: 200, market_place_tax: 0
            }
        });
        await prismaClient.businessUser.create({
            data: { uuid: companyUserId, business_info_uuid: businessId, password: 'x', status: 'active' }
        });
        await prismaClient.businessUser.create({
            data: { uuid: otherCompanyUserId, business_info_uuid: otherBusinessId, password: 'x', status: 'active' }
        });
        await prismaClient.termsOfService.create({
            data: { uuid: uuidV4(), version: '1.0', type: 'B2B_BUSINESS_MSA', content: '<p>Termos</p>', is_active: true }
        });

        token = new BusinessRegistrationJWToken().create(businessId);
        otherToken = new BusinessRegistrationJWToken().create(otherBusinessId);
        companyToken = createCompanyToken(companyUserId);
        otherCompanyToken = createCompanyToken(otherCompanyUserId);
    });

    describe('protected routes', () => {
        it.each([
            ['get', 'contract'],
            ['post', 'sign-contract'],
            ['post', 'onboarding-pix'],
            ['get', 'onboarding-fee']
        ])('%s %s requires a token of this business', async (method, route) => {
            const url = `/business/${businessId}/${route}`;
            const call = () => (request(app) as any)[method](url);

            expect((await call()).status).toBe(401);
            expect((await call().set(bearer('token-invalido'))).status).toBe(401);
            expect((await call().set(bearer(otherToken))).status).toBe(403);
            expect((await call().set(bearer(otherCompanyToken))).status).toBe(403);
        });

        it('should accept the logged partner of the same company', async () => {
            const response = await request(app).get(`/business/${businessId}/contract`).set(bearer(companyToken));

            expect(response.status).toBe(200);
        });

        it('should sign the contract and then generate the Pix with the registration token', async () => {
            const contract = await request(app).get(`/business/${businessId}/contract`).set(bearer(token));
            expect(contract.status).toBe(200);

            const signed = await request(app).post(`/business/${businessId}/sign-contract`).set(bearer(token));
            expect(signed.status).toBe(200);

            const business = await prismaClient.businessInfo.findUnique({ where: { uuid: businessId } });
            expect(business?.status).toBe('awaiting_payment');

            const fee = await request(app).get(`/business/${businessId}/onboarding-fee`).set(bearer(token));
            expect(fee.body).toEqual({ fee_cents: 20000 });

            (SicrediPixProvider.prototype.createImmediateCharge as jest.Mock).mockResolvedValue({
                txid: `txid-${uuidV4()}`,
                pixCopiaECola: 'pix-simulado',
                expirationDate: new Date()
            });
            const pix = await request(app).post(`/business/${businessId}/onboarding-pix`).set(bearer(token));
            expect(pix.status).toBe(201);
            expect(pix.body.pixCopiaECola).toBe('pix-simulado');
        });
    });

    describe('follow-up by document', () => {
        const check = (doc: string, ip = nextIp()) => request(app).get(`/business/check/${doc}`).set('x-real-ip', ip);
        const askLink = (doc: string) => request(app).post('/business/access-link').set('x-real-ip', nextIp()).send({ document: doc });

        it('should return only the status and a masked e-mail', async () => {
            const response = await check(document);

            expect(response.status).toBe(200);
            expect(Object.keys(response.body).sort()).toEqual(['masked_email', 'status']);
            expect(response.body.masked_email).toBe('do***@teste.com');
        });

        it('should e-mail a link that opens the contract', async () => {
            const response = await askLink(document);

            expect(response.status).toBe(200);
            expect(sendMail()).toHaveBeenCalledTimes(1);
            const mail = sendMail().mock.calls[0][0];
            expect(mail.to).toBe(email);

            const [, linkToken] = mail.body.match(/http:\/\/credenciamento\.test\/#cadastro=[\w-]+&token=([\w.-]+)/);
            const contract = await request(app).get(`/business/${businessId}/contract`).set(bearer(linkToken));
            expect(contract.status).toBe(200);
        });

        it('should answer the same way for an unknown document, without sending e-mail', async () => {
            const response = await askLink(unknownDocument);

            expect(response.status).toBe(200);
            expect(response.body.message).toContain('Se houver um cadastro');
            expect(sendMail()).not.toHaveBeenCalled();
        });

        it('should limit repeated lookups from the same address', async () => {
            const ip = nextIp();
            for (let i = 0; i < 10; i++) {
                expect((await check(unknownDocument, ip)).status).toBe(404);
            }
            expect((await check(unknownDocument, ip)).status).toBe(429);
        });
    });
});
