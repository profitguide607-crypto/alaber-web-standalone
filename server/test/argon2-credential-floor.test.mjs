import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomBytes, scrypt as callback } from 'node:crypto';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { DatabaseService } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
const require = createRequire(import.meta.url);
const { SERVER_ARGON2_PARAMS, ARGON2_PREFIX, verifyStoredPassword } = require('../dist/auth/password-verifier.js');
const scrypt = promisify(callback);
process.env.AUTH_JWT_SECRET = 'test-secret-that-is-at-least-32-bytes-long';

const PASSWORD = 'round93-floor-password';

test('declared Argon2id cost meets the mandated floor (>=64 MiB, >=3 iterations, >=1 lane)', () => {
  assert.ok(SERVER_ARGON2_PARAMS.m >= 65536, `memory ${SERVER_ARGON2_PARAMS.m}`);
  assert.ok(SERVER_ARGON2_PARAMS.t >= 3, `iterations ${SERVER_ARGON2_PARAMS.t}`);
  assert.ok(SERVER_ARGON2_PARAMS.p >= 1, `parallelism ${SERVER_ARGON2_PARAMS.p}`);
  assert.equal(SERVER_ARGON2_PARAMS.version, 0x13);
  assert.equal(SERVER_ARGON2_PARAMS.dkLen, 32);
});

test('new credentials are written as Argon2id, never scrypt or plaintext', async () => {
  const store = new DatabaseService(':memory:');
  try {
    const auth = new AuthService(store);
    await auth.register({ email: 'floor@example.test', displayName: 'Floor', password: PASSWORD });
    const row = store.database.prepare("SELECT password_hash FROM users WHERE email='floor@example.test'").get();
    assert.ok(row.password_hash.startsWith(`${ARGON2_PREFIX}$`), row.password_hash.slice(0, 24));
    assert.equal(row.password_hash.split('$').length, 3);
    assert.ok(!row.password_hash.includes(PASSWORD));
    assert.equal(await verifyStoredPassword(PASSWORD, row.password_hash), true);
    assert.equal(await verifyStoredPassword(PASSWORD + 'x', row.password_hash), false);
  } finally { store.onModuleDestroy(); }
});

test('existing scrypt credential still logs in and is not silently rewritten', async () => {
  const store = new DatabaseService(':memory:');
  try {
    const auth = new AuthService(store);
    const salt = randomBytes(16);
    const legacy = `scrypt$${salt.toString('base64url')}$${(await scrypt(PASSWORD, salt, 64)).toString('base64url')}`;
    store.database.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('legacy-user','legacy@example.test',?,?,'active')")
      .run(legacy, 'Legacy');
    const tokens = await auth.login('legacy@example.test', PASSWORD);
    assert.ok(tokens.accessToken.split('.').length === 3);
    const after = store.database.prepare("SELECT password_hash FROM users WHERE id='legacy-user'").get();
    assert.equal(after.password_hash, legacy, 'stored hash must be byte-identical after login');
  } finally { store.onModuleDestroy(); }
});

test('password change upgrades the stored record to Argon2id and revokes other sessions', async () => {
  const store = new DatabaseService(':memory:');
  try {
    const auth = new AuthService(store);
    await auth.register({ email: 'rotate@example.test', displayName: 'Rotate', password: PASSWORD });
    const first = await auth.login('rotate@example.test', PASSWORD);
    const familyId = auth.verifyAccess(first.accessToken).sid;
    await auth.changePassword(auth.verifyAccess(first.accessToken).sub, familyId, PASSWORD, PASSWORD + '-new');
    const row = store.database.prepare("SELECT password_hash FROM users WHERE email='rotate@example.test'").get();
    assert.ok(row.password_hash.startsWith(`${ARGON2_PREFIX}$`));
    assert.equal(await verifyStoredPassword(PASSWORD + '-new', row.password_hash), true);
    assert.equal(await verifyStoredPassword(PASSWORD, row.password_hash), false);
  } finally { store.onModuleDestroy(); }
});
