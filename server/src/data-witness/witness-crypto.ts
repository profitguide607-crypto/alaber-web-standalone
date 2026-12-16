import { createCipheriv, createDecipheriv, createHash, createHmac, createPublicKey, sign, verify, timingSafeEqual, randomBytes, type KeyObject } from 'node:crypto';
// INACTIVE: no DI module, route, environment defaults or existing-store imports.
export const fail = (): never => { throw new Error('data_witness_fresh_review_required'); };
function encode(v: any, depth: number): string {
    if (depth > 32)
        fail();
    if (v === null || typeof v === 'boolean')
        return JSON.stringify(v);
    if (typeof v === 'string') {
        if (v.length > 12000000)
            fail();
        return JSON.stringify(v);
    }
    if (typeof v === 'number' && Number.isSafeInteger(v))
        return JSON.stringify(v);
    if (Array.isArray(v)) {
        if (v.length > 10000)
            fail();
        return '[' + v.map(x => encode(x, depth + 1)).join(',') + ']';
    }
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
        if (Object.keys(v).length > 64)
            fail();
        return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + encode(v[k], depth + 1)).join(',') + '}';
    }
    return fail();
}
export const canonical = (v: any): string => encode(v, 0);
export const digest = (v: unknown) => createHash('sha256').update(canonical(v)).digest('hex');
export const hex = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
export const nonce = () => randomBytes(32).toString('hex');
export const ZERO = '0'.repeat(64);
export function exact(v: any, keys: string[]) {
    if (!v || Object.getPrototypeOf(v) !== Object.prototype || Object.keys(v).sort().join('|') !== keys.slice().sort().join('|'))
        fail();
}
export function bounded(v: any, max = 8192) {
    if (Buffer.byteLength(canonical(v)) > max)
        fail();
}
export function signed(body: Record<string, any>, key: KeyObject) { return { ...body, signature: sign(null, Buffer.from(canonical(body)), key).toString('base64url') }; }
export function verified(value: any, key: KeyObject) {
    if (!value || typeof value.signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/.test(value.signature))
        fail();
    const { signature, ...body } = value;
    bounded(value);
    if (!verify(null, Buffer.from(canonical(body)), key, Buffer.from(signature, 'base64url')))
        fail();
    return body;
}
export function independent(keys: Buffer[], forbidden: Buffer[] = []) {
    if (keys.some(k => !Buffer.isBuffer(k) || k.length !== 32) || forbidden.some(k => !Buffer.isBuffer(k) || k.length !== 32))
        fail();
    for (let i = 0; i < keys.length; i++)
        for (const other of [...keys.slice(i + 1), ...forbidden])
            if (timingSafeEqual(keys[i], other))
                fail();
}
export class WitnessCrypto {
    readonly publicKey: KeyObject;
    readonly keyId: string;
    constructor(private readonly signing: KeyObject, private readonly audit: Buffer, private readonly encryption: Buffer, forbidden: Buffer[]) {
        if (signing.asymmetricKeyType !== 'ed25519' || signing.type !== 'private' || forbidden.length < 2)
            fail();
        this.audit = Buffer.from(audit);
        this.encryption = Buffer.from(encryption);
        const seed = Buffer.from(signing.export({ format: 'jwk' }).d!, 'base64url');
        try {
            independent([seed, audit, encryption], forbidden);
        }
        finally {
            seed.fill(0);
        }
        this.publicKey = createPublicKey(signing);
        this.keyId = digest(this.publicKey.export({ format: 'jwk' }));
    }
    receipt(body: Record<string, any>) { return signed({ ...body, key_id: this.keyId }, this.signing); }
    mac(body: unknown) { return createHmac('sha256', this.audit).update('data-witness-audit-v1\0' + canonical(body)).digest('hex'); }
    auditValid(body: unknown, tag: unknown) {
        if (!hex(tag))
            return false;
        return timingSafeEqual(Buffer.from(this.mac(body), 'hex'), Buffer.from(tag, 'hex'));
    }
    seal(body: unknown) { const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.encryption, iv); cipher.setAAD(Buffer.from('data-witness-journal-v1')); const bytes = Buffer.concat([cipher.update(canonical(body), 'utf8'), cipher.final()]); return { version: 1, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), data: bytes.toString('base64url') }; }
    open(v: any) {
        try {
            exact(v, ['version', 'iv', 'tag', 'data']);
            if (v.version !== 1 || typeof v.iv !== 'string' || v.iv.length !== 16 || typeof v.tag !== 'string' || v.tag.length !== 22 || typeof v.data !== 'string' || v.data.length > 12000000)
                fail();
            const iv = Buffer.from(v.iv, 'base64url'), tag = Buffer.from(v.tag, 'base64url'), bytes = Buffer.from(v.data, 'base64url');
            if (iv.length !== 12 || tag.length !== 16 || iv.toString('base64url') !== v.iv || tag.toString('base64url') !== v.tag || bytes.toString('base64url') !== v.data)
                fail();
            const decipher = createDecipheriv('aes-256-gcm', this.encryption, iv);
            decipher.setAAD(Buffer.from('data-witness-journal-v1'));
            decipher.setAuthTag(tag);
            return JSON.parse(Buffer.concat([decipher.update(bytes), decipher.final()]).toString('utf8'));
        }
        catch {
            return fail();
        }
    }
}
