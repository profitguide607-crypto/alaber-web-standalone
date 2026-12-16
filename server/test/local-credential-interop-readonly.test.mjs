import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, scrypt as callback } from 'node:crypto';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { DatabaseService } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
const require = createRequire(import.meta.url);
const { encodeLocalCredentialVerifier, verifyStoredPassword, runCredentialKdf, CredentialVerificationBusy } =
  require('../dist/auth/password-verifier.js');
const scrypt = promisify(callback);
// Public vector derived AND verified by the unchanged Flutter LocalAuthService.
// No real credential, application workspace, payment, invoice or stock fixture.
const password = 'public-interop-vector-only-π';
const dartRecord = '{"salt":"AAECAwQFBgcICQoLDA0ODw==","hash":"HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs="}';
const local = encodeLocalCredentialVerifier(dartRecord);

test('Node CommonJS can load portable Argon2 and accepts unchanged Dart verifier', async () => {
  assert.equal(local, 'local-argon2id-v1$AAECAwQFBgcICQoLDA0ODw$HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs');
  assert.equal(await verifyStoredPassword(password, local), true);
  assert.equal(await verifyStoredPassword(password+'-wrong', local), false);
  assert.equal(await verifyStoredPassword(' '+password, local), false);
  assert.equal(dartRecord, '{"salt":"AAECAwQFBgcICQoLDA0ODw==","hash":"HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs="}');
});

test('existing scrypt hashes still verify without rehash or password change', async () => {
  const salt=Buffer.alloc(16, 5); const hash=await scrypt(password,salt,64);
  const stored=`scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
  assert.equal(await verifyStoredPassword(password,stored),true);
  assert.equal(await verifyStoredPassword('wrong',stored),false);
  assert.equal(await verifyStoredPassword(password,stored+'$extra'),false);
});

test('legacy passwords retain DTO Unicode emoji and presentation-selector length semantics', async () => {
  for(const unicode of ['🔒'.repeat(256), '✈️'.repeat(256)]) {
    assert.ok(unicode.length>256);
    const salt=Buffer.alloc(16,7);const hash=await scrypt(unicode,salt,64);
    const stored=`scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
    assert.equal(await verifyStoredPassword(unicode,stored),true);
    assert.equal(await verifyStoredPassword(unicode+'x',stored),false);
  }
});

test('malformed formats, arbitrary costs and oversized values fail before derivation', async () => {
  for(const record of ['not-json','[]','null','{}','{"salt":null,"hash":1}',dartRecord.replace('==','='),
    dartRecord.replace('"salt":','"cost":999999999,"salt":'), ' '.repeat(257)]) {
    assert.throws(()=>encodeLocalCredentialVerifier(record),/local_credential_record_invalid/);
  }
  for(const stored of ['', 'argon2id$v=19$m=999999999,p=999', 'scrypt$bad$bad',
    local+'$extra', local.replace('AAECAw','AAECA='), local.replace('v1','v2'), 'x'.repeat(257)]) {
    assert.equal(await verifyStoredPassword(password,stored),false);
  }
  for(const invalid of ['', 'x'.repeat(257), null, {}, 1])assert.equal(await verifyStoredPassword(invalid,local),false);
});

test('KDF admission is bounded, releases thrown work and never exceeds two derivations', async () => {
  let release;const blocked=new Promise(resolve=>{release=resolve;});let running=0,max=0;
  const jobs=Array.from({length:10},()=>runCredentialKdf(async()=>{
    running++;max=Math.max(max,running);await blocked;running--;return true;
  }));
  await assert.rejects(runCredentialKdf(async()=>false),CredentialVerificationBusy);
  assert.equal(running,2);release();assert.deepEqual(await Promise.all(jobs),Array(10).fill(true));assert.equal(max,2);
  await assert.rejects(runCredentialKdf(async()=>{throw new Error('public-test-failure');}),/public-test-failure/);
  assert.equal(await verifyStoredPassword(password,local),true);
});

test('real AuthService login preserves identifier verifier and grants no new roles', async () => {
  const previous=process.env.AUTH_JWT_SECRET;process.env.AUTH_JWT_SECRET=randomBytes(48).toString('hex');
  const store=new DatabaseService(':memory:');const db=store.database;
  try {
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('interop-user','interop@example.invalid',?,'Identity metadata only','active')").run(local);
    const service=new AuthService(store);const tokens=await service.login('interop@example.invalid',password,'127.0.0.1');
    assert.equal(service.verifyAccess(tokens.accessToken).sub,'interop-user');
    assert.equal(db.prepare("SELECT password_hash FROM users WHERE id='interop-user'").get().password_hash,local);
    assert.equal(db.prepare("SELECT count(*) n FROM user_company_roles WHERE user_id='interop-user'").get().n,0);
    assert.deepEqual(service.profile('interop-user').companyRoles,[]);
    await assert.rejects(service.login('interop@example.invalid','wrong','127.0.0.1'),e=>e.getStatus()===401);
    db.prepare("UPDATE users SET status='suspended' WHERE id='interop-user'").run();
    await assert.rejects(service.login('interop@example.invalid',password,'127.0.0.1'),e=>e.getStatus()===401);
    for(const table of ['orders','sales_invoices','journal_entries'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {store.onModuleDestroy();if(previous===undefined)delete process.env.AUTH_JWT_SECRET;else process.env.AUTH_JWT_SECRET=previous;}
});
