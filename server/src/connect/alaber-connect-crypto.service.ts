import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';

export type EncryptedSecret = { ciphertext: string; nonce: string; tag: string };

@Injectable()
export class AlaberConnectCryptoService {
  private key(): Buffer {
    const raw = process.env.WHATSAPP_ENCRYPTION_KEY;
    if (!raw) throw new ServiceUnavailableException('WHATSAPP_ENCRYPTION_KEY is not configured');
    let key: Buffer;
    try {
      key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64url');
    } catch { throw new ServiceUnavailableException('WHATSAPP_ENCRYPTION_KEY must encode 32 bytes'); }
    if (key.length !== 32) throw new ServiceUnavailableException('WHATSAPP_ENCRYPTION_KEY must encode exactly 32 bytes');
    return key;
  }
  encrypt(value: string): EncryptedSecret {
    if (!value || value.length > 8192) throw new ServiceUnavailableException('Secret is empty or too large');
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), nonce);
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return { ciphertext: ciphertext.toString('base64url'), nonce: nonce.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
  }
  decrypt(secret: EncryptedSecret): string {
    try {
      const nonce = Buffer.from(secret.nonce, 'base64url');
      const decipher = createDecipheriv('aes-256-gcm', this.key(), nonce);
      decipher.setAuthTag(Buffer.from(secret.tag, 'base64url'));
      return Buffer.concat([decipher.update(Buffer.from(secret.ciphertext, 'base64url')), decipher.final()]).toString('utf8');
    } catch { throw new ServiceUnavailableException('Stored secret cannot be decrypted'); }
  }
}
