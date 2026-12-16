import { ConflictException, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { CatalogUploadInput } from './catalog-upload.types';

@Injectable()
export class CatalogUploadService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  create(userId: string, companyId: string, productId: string, input: CatalogUploadInput) {
    this.accounting.assertCompanyPermission(userId, companyId, 'catalog:write');
    if (!this.store.database.prepare('SELECT 1 FROM products WHERE id=?').get(productId)) {
      throw new ConflictException('Product not found');
    }
    this.validate(input);
    const uploadBase = process.env.MEDIA_UPLOAD_BASE_URL;
    const publicBase = process.env.MEDIA_PUBLIC_BASE_URL;
    if (!uploadBase || !publicBase) {
      throw new ConflictException('Media storage is not configured for this environment');
    }
    const safeName = input.fileName.replace(/[^A-Za-z0-9._-]/g, '_');
    const storageKey = `catalog/${companyId}/${productId}/${randomUUID()}-${safeName}`;
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    return {
      storageKey,
      method: 'PUT',
      uploadUrl: `${uploadBase.replace(/\/$/, '')}/${encodeURIComponent(storageKey)}`,
      publicUrl: `${publicBase.replace(/\/$/, '')}/${encodeURIComponent(storageKey)}`,
      expiresAt,
      headers: { 'content-type': input.mimeType },
      maxBytes: 4_194_304,
    };
  }

  private validate(input: CatalogUploadInput) {
    if (!Number.isSafeInteger(input.byteSize) || input.byteSize < 16 || input.byteSize > 4_194_304 || !['image/jpeg','image/png','image/webp'].includes(input.mimeType)) throw new ConflictException('Invalid image type or 4 MiB byte limit');
    if (input.width && input.height && input.width * input.height > 40_000_000) {
      throw new ConflictException('Image dimensions exceed the allowed area');
    }
  }
}
