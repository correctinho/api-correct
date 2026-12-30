import { IStorage, UploadResponse } from './storage';
import { MulterFile } from '../../shared/multer/multer-memory.config';
import { CloudflareR2Storage } from './implementations/cloudflare-r2/cloudflare-r2.storage';
import { FakeStorage } from './implementations/fake/fake.storage';

/**
 * Escolhe a cada chamada: STORAGE_PROVIDER=fake guarda os arquivos em disco temporário (nunca em produção);
 * senão usa o Cloudflare R2. O R2 só é criado no primeiro uso real.
 * Existe para o ambiente local nunca enviar arquivos de teste para o bucket de verdade.
 */
export class StorageSelector implements IStorage {
  private r2?: CloudflareR2Storage;
  private static fake?: FakeStorage;

  private pick(): IStorage {
    if (process.env.STORAGE_PROVIDER === 'fake' && process.env.NODE_ENV !== 'production') {
      StorageSelector.fake ??= new FakeStorage();
      return StorageSelector.fake;
    }
    this.r2 ??= new CloudflareR2Storage();
    return this.r2;
  }

  upload(file: MulterFile, folder: string, isPrivate?: boolean, keepOriginal?: boolean): Promise<UploadResponse> {
    return this.pick().upload(file, folder, isPrivate, keepOriginal);
  }

  delete(filePath: string, isPrivate?: boolean): Promise<void> {
    return this.pick().delete(filePath, isPrivate);
  }

  async getPresignedUrl(filePath: string): Promise<string> {
    const s = this.pick();
    if (!s.getPresignedUrl) throw new Error('Este armazenamento não gera link temporário.');
    return s.getPresignedUrl(filePath);
  }
}
