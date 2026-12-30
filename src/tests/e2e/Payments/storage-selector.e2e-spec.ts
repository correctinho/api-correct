import { StorageSelector } from '../../../infra/providers/storage/storage-selector';
import { CloudflareR2Storage } from '../../../infra/providers/storage/implementations/cloudflare-r2/cloudflare-r2.storage';

// O ambiente local usa armazenamento falso para nunca enviar arquivo de teste ao bucket de verdade.
describe('StorageSelector', () => {
    const file: any = { fieldname: 'file', originalname: 'a.pdf', encoding: '7bit', mimetype: 'application/pdf', buffer: Buffer.from('%PDF-1.4 teste'), size: 14 };
    const oldEnv = { ...process.env };
    let r2Upload: jest.SpyInstance;

    beforeEach(() => {
        r2Upload = jest.spyOn(CloudflareR2Storage.prototype, 'upload').mockResolvedValue({ data: { url: 'real', path: 'real' }, error: null });
    });
    afterEach(() => {
        process.env = { ...oldEnv };
        jest.restoreAllMocks();
    });

    it('com STORAGE_PROVIDER=fake guarda no armazenamento falso e não toca no R2', async () => {
        process.env.STORAGE_PROVIDER = 'fake';
        const s = new StorageSelector();
        const res = await s.upload(file, 'invoice-proofs', true, true);
        expect(res.error).toBeNull();
        expect(res.data!.path).toMatch(/^invoice-proofs\//);
        expect(await s.getPresignedUrl(res.data!.path)).toContain('fake');
        expect(r2Upload).not.toHaveBeenCalled();
        await s.delete(res.data!.path, true);
    });

    it('sem a variável usa o R2', async () => {
        delete process.env.STORAGE_PROVIDER;
        const res = await new StorageSelector().upload(file, 'x', true);
        expect(res.data!.path).toBe('real');
        expect(r2Upload).toHaveBeenCalledTimes(1);
    });

    it('em produção o armazenamento falso é ignorado, mesmo com a variável ligada', async () => {
        process.env.STORAGE_PROVIDER = 'fake';
        process.env.NODE_ENV = 'production';
        const res = await new StorageSelector().upload(file, 'x', true);
        expect(res.data!.path).toBe('real');
        expect(r2Upload).toHaveBeenCalledTimes(1);
    });
});
