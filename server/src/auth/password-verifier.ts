import { scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { maxLength, minLength } from 'class-validator';

const scrypt = promisify(scryptCallback);
const LOCAL_PREFIX = 'local-argon2id-v1';
/** Server-side credential prefix. Distinct from the imported Dart verifier so
 * provenance stays auditable; both use the same validated Argon2id parameters. */
export const ARGON2_PREFIX = 'argon2id-v1';
/** Cost for server-side credentials. Owner-mandated floor: memory >= 64 MiB,
 * iterations >= 3, parallelism >= 1 (v19). Applies to every NEW write. */
export const SERVER_ARGON2_PARAMS = { m: 65536, t: 3, p: 1, version: 0x13, dkLen: 32,
  maxmem: 128 * 1024 * 1024, asyncTick: 8 } as const;
/** Cost of the imported Flutter LocalAuthService record. This is NOT a policy
 * choice: these are the exact parameters the shipped Dart client derives with,
 * so changing them would break every imported identity. Kept verbatim. */
export const LOCAL_ARGON2_PARAMS = { m: 19456, t: 2, p: 1, version: 0x13, dkLen: 32,
  maxmem: 32 * 1024 * 1024, asyncTick: 8 } as const;
const MAX_ACTIVE = 2;
const MAX_WAITING = 8;
let active = 0;
const waiting: Array<() => void> = [];

export class CredentialVerificationBusy extends Error {
  constructor() { super('credential_verification_capacity'); }
}

/** Dedicated bound for credential WRITES. Unlike the verifier it waits instead
 * of failing fast: a registration burst must not surface as a 503 to a user who
 * has no retry path, while concurrency stays capped. */
const WRITE_MAX_ACTIVE = 2;
const WRITE_MAX_WAITING = 62;
let writeActive = 0;
const writeWaiting: Array<() => void> = [];
export async function runCredentialKdfQueued<T>(work: () => Promise<T>): Promise<T> {
  if (writeActive >= WRITE_MAX_ACTIVE) {
    if (writeWaiting.length >= WRITE_MAX_WAITING) throw new CredentialVerificationBusy();
    await new Promise<void>(resolve => writeWaiting.push(resolve));
  } else {
    writeActive++;
  }
  try { return await work(); }
  finally {
    const next = writeWaiting.shift();
    if (next) next();
    else writeActive--;
  }
}

/** Process-wide bound shared by both verifier formats; no unbounded KDF queue. */
export async function runCredentialKdf<T>(work: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) {
    if (waiting.length >= MAX_WAITING) throw new CredentialVerificationBusy();
    await new Promise<void>(resolve => waiting.push(resolve));
  } else {
    active++;
  }
  try { return await work(); }
  finally {
    const next = waiting.shift();
    if (next) next(); // Transfer the occupied slot, do not transiently release it.
    else active--;
  }
}

function base64url(text: string, bytes: number): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  const value = Buffer.from(text, 'base64url');
  if (value.length !== bytes || value.toString('base64url') !== text) {
    value.fill(0); return null;
  }
  return value;
}

function standardBase64(value: unknown, bytes: number): Buffer | null {
  if (typeof value !== 'string' || value.length > 100 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length !== bytes || decoded.toString('base64') !== value) {
    decoded.fill(0); return null;
  }
  return decoded;
}

/** Converts only the existing Flutter secure-storage verifier, never plaintext.
 * No database/role writes, authority promotion or automatic password rehashing.
 * The future owner-authorized binding flow must validate origin and ownership.
 */
export function encodeLocalCredentialVerifier(encoded: string): string {
  if (typeof encoded !== 'string' || encoded.length > 256) throw new Error('local_credential_record_invalid');
  let record: unknown;
  try { record = JSON.parse(encoded); } catch { throw new Error('local_credential_record_invalid'); }
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
      Object.keys(record).sort().join(',') !== 'hash,salt') throw new Error('local_credential_record_invalid');
  const values = record as { salt: unknown; hash: unknown };
  const salt = standardBase64(values.salt, 16);
  const hash = standardBase64(values.hash, 32);
  if (!salt || !hash) { salt?.fill(0); hash?.fill(0); throw new Error('local_credential_record_invalid'); }
  try { return `${LOCAL_PREFIX}$${salt.toString('base64url')}$${hash.toString('base64url')}`; }
  finally { salt.fill(0); hash.fill(0); }
}

/** Existing scrypt accounts retain their format. Imported local hashes use
 * exactly the fixed Argon2id v19 parameters of LocalAuthService, never costs
 * or algorithms supplied by an HTTP caller. Parsing is bounded before any KDF.
 */
export async function verifyStoredPassword(password: string, stored: string): Promise<boolean> {
  // Match existing LoginDto semantics, including surrogate pairs and emoji
  // presentation selectors; a JS code-unit limit would reject valid old logins.
  if (typeof password !== 'string' || !minLength(password, 1) || !maxLength(password, 256) ||
      typeof stored !== 'string' || stored.length > 256) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const [algorithm, saltText, hashText] = parts;
  if (algorithm !== 'scrypt' && algorithm !== LOCAL_PREFIX && algorithm !== ARGON2_PREFIX) return false;
  const salt = base64url(saltText, 16);
  const expected = base64url(hashText, algorithm === 'scrypt' ? 64 : 32);
  if (!salt || !expected) { salt?.fill(0); expected?.fill(0); return false; }
  const input = Buffer.from(password, 'utf8');
  try {
    return await runCredentialKdf(async () => {
      let legacy: Uint8Array | undefined;
      let local: Uint8Array | undefined;
      try {
        // scrypt runs for every attempt, including the unknown-user dummy, so a
        // missing account is never cheaper than a legacy account. Argon2id runs
        // with the cost of the stored format: the imported Dart record must use
        // the Dart parameters, a server record uses the mandated floor.
        legacy = await scrypt(input, salt, 64) as Buffer;
        if (algorithm !== 'scrypt') {
          local = await argon2idAsync(input, salt,
            algorithm === LOCAL_PREFIX ? LOCAL_ARGON2_PARAMS : SERVER_ARGON2_PARAMS);
        }
        return timingSafeEqual(expected, algorithm === 'scrypt' ? legacy : local!);
      } finally { legacy?.fill(0); local?.fill(0); }
    });
  } finally { input.fill(0); salt.fill(0); expected.fill(0); }
}
