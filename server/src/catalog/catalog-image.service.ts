import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';

export type CatalogImageInput = {
  url: string; altText?: string; storageKey?: string; mimeType?: string; byteSize?: number;
  width?: number; height?: number; sortOrder?: number; isPrimary?: boolean;
};

@Injectable()
export class CatalogImageService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}

  list(userId: string, companyId: string, productId: string) {
    this.authorizeProduct(userId, companyId, productId);
    return this.store.database.prepare(`SELECT id,url,alt_text,storage_key,mime_type,byte_size,width,height,sort_order,is_primary
      FROM product_images WHERE product_id=? ORDER BY is_primary DESC,sort_order,id`).all(productId);
  }

  create(userId: string, companyId: string, productId: string, input: CatalogImageInput) {
    this.authorizeProduct(userId, companyId, productId);
    this.validateInput(input);
    const db = this.store.database;
    const id = randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (input.storageKey && db.prepare('SELECT 1 FROM product_images WHERE storage_key=?').get(input.storageKey)) {
        throw new BadRequestException('Image storage key already exists');
      }
      const primary = input.isPrimary === true;
      if (primary) db.prepare('UPDATE product_images SET is_primary=0 WHERE product_id=?').run(productId);
      const order = input.sortOrder ?? this.nextOrder(productId);
      db.prepare(`INSERT INTO product_images(id,product_id,url,alt_text,sort_order,storage_key,mime_type,byte_size,width,height,is_primary)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id,productId,input.url,input.altText??'',order,input.storageKey??null,
        input.mimeType??'image/jpeg',input.byteSize??null,input.width??null,input.height??null,primary?1:0);
      this.accounting.audit(userId,'catalog.image_added','product_image',id,{companyId,productId,storageKey:input.storageKey??null});
      db.exec('COMMIT');
      return this.get(id);
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  update(userId: string, companyId: string, productId: string, imageId: string, input: {altText?: string; sortOrder?: number; isPrimary?: boolean}) {
    this.authorizeProduct(userId, companyId, productId);
    const existing = this.store.database.prepare('SELECT id FROM product_images WHERE id=? AND product_id=?').get(imageId,productId);
    if (!existing) throw new NotFoundException('Product image not found');
    const db = this.store.database;
    db.exec('BEGIN IMMEDIATE');
    try {
      if (input.isPrimary === true) db.prepare('UPDATE product_images SET is_primary=0 WHERE product_id=?').run(productId);
      const fields:string[]=[]; const values:any[]=[];
      if (input.altText !== undefined) { fields.push('alt_text=?'); values.push(input.altText); }
      if (input.sortOrder !== undefined) { fields.push('sort_order=?'); values.push(input.sortOrder); }
      if (input.isPrimary !== undefined) { fields.push('is_primary=?'); values.push(input.isPrimary?1:0); }
      if (!fields.length) throw new BadRequestException('No image changes supplied');
      values.push(imageId,productId);
      db.prepare(`UPDATE product_images SET ${fields.join(',')} WHERE id=? AND product_id=?`).run(...values);
      this.accounting.audit(userId,'catalog.image_updated','product_image',imageId,{companyId,productId,changes:input});
      db.exec('COMMIT');
      return this.get(imageId);
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  remove(userId: string, companyId: string, productId: string, imageId: string) {
    this.authorizeProduct(userId, companyId, productId);
    const image = this.store.database.prepare('SELECT id,storage_key FROM product_images WHERE id=? AND product_id=?').get(imageId,productId) as {id:string;storage_key:string|null}|undefined;
    if (!image) throw new NotFoundException('Product image not found');
    this.store.database.prepare('DELETE FROM product_images WHERE id=? AND product_id=?').run(imageId,productId);
    this.accounting.audit(userId,'catalog.image_removed','product_image',imageId,{companyId,productId,storageKey:image.storage_key});
    return {id:imageId,removed:true,storageKey:image.storage_key};
  }

  private get(id:string) {
    const image=this.store.database.prepare(`SELECT id,url,alt_text,storage_key,mime_type,byte_size,width,height,sort_order,is_primary
      FROM product_images WHERE id=?`).get(id);
    if (!image) throw new NotFoundException('Product image not found');
    return image;
  }
  private nextOrder(productId:string) {
    const row=this.store.database.prepare('SELECT COALESCE(MAX(sort_order),-1)+1 AS value FROM product_images WHERE product_id=?').get(productId) as {value:number};
    return row.value;
  }
  private authorizeProduct(userId:string,companyId:string,productId:string) {
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    const product=this.store.database.prepare('SELECT id FROM products WHERE id=?').get(productId);
    if (!product) throw new NotFoundException('Product not found');
  }
  private validateInput(input:CatalogImageInput) {
    const localData = /^data:image\/(jpeg|png|webp);base64,/.test(input.url);
    const bundledAsset = /^assets\/products\/[a-zA-Z0-9._-]+\.(?:jpe?g|png|webp)$/i.test(input.url);
    if (!input.url.startsWith('https://') && !localData && !bundledAsset) {
      throw new BadRequestException('Image URL must use HTTPS, a bundled product asset, or a supported local image data URL');
    }
    if (input.byteSize !== undefined && input.byteSize>25_000_000) throw new BadRequestException('Image exceeds 25 MB');
    if (input.width !== undefined && input.height !== undefined && input.width*input.height>40_000_000) {
      throw new BadRequestException('Image dimensions exceed the allowed area');
    }
  }
}
