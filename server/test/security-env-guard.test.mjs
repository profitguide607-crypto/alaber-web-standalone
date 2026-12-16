// R90 / PCM-SEC-01 — D-02: production refuses to boot on a missing or weak
// security flag; test/development warn only. Asserted on the real guard and on a
// real spawned production process, never on a mocked decision.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { inspectSecurityEnv, assertSecurityEnv } from '../dist/http/security-env-guard.js';

const STRONG = 'a'.repeat(48);
const SAFE_PROD = {
  NODE_ENV: 'production',
  AUTH_JWT_SECRET: STRONG,
  OTP_PEPPER: 'pepper-value-with-enough-entropy',
  OTP_TTL_SECONDS: '300',
  OTP_MAX_ATTEMPTS: '5',
  OTP_HASH_ALGO: 'sha256',
  SESSION_TTL_SECONDS: '604800',
  TOKEN_SECRET: 'token-secret-distinct-from-jwt',
  CORS_ORIGINS: 'https://alaber.example',
};

test('production without OTP_PEPPER is refused', () => {
  const env = { ...SAFE_PROD, OTP_PEPPER: '' };
  const verdict = inspectSecurityEnv(env);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.blocking.some((f) => f.flag === 'OTP_PEPPER'));
  assert.throws(() => assertSecurityEnv(env), /SECURITY_ENV_UNSAFE:OTP_PEPPER/);
});

test('production with safe values is accepted', () => {
  const verdict = inspectSecurityEnv(SAFE_PROD);
  assert.deepEqual(verdict.blocking, []);
  assert.equal(verdict.ok, true);
  assert.equal(assertSecurityEnv(SAFE_PROD).ok, true);
});

test('test environment only warns when the flag is missing', () => {
  const env = { NODE_ENV: 'test', AUTH_JWT_SECRET: STRONG };
  const verdict = assertSecurityEnv(env); // must not throw
  assert.equal(verdict.ok, true);
  assert.equal(verdict.blocking.length, 0);
  assert.ok(verdict.warnings.some((f) => f.flag === 'OTP_PEPPER'));
  assert.ok(verdict.warnings.some((f) => f.flag === 'TOKEN_SECRET'));
});

test('weak values are rejected in production: short pepper, long TTL, bad algorithm', () => {
  const weakPepper = inspectSecurityEnv({ ...SAFE_PROD, OTP_PEPPER: 'short' });
  assert.ok(weakPepper.blocking.some((f) => f.flag === 'OTP_PEPPER' && f.reason.includes('16')));
  const weakTtl = inspectSecurityEnv({ ...SAFE_PROD, OTP_TTL_SECONDS: '3600' });
  assert.ok(weakTtl.blocking.some((f) => f.flag === 'OTP_TTL_SECONDS'));
  const weakAlgo = inspectSecurityEnv({ ...SAFE_PROD, OTP_HASH_ALGO: 'md5' });
  assert.ok(weakAlgo.blocking.some((f) => f.flag === 'OTP_HASH_ALGO'));
  const reused = inspectSecurityEnv({ ...SAFE_PROD, OTP_PEPPER: STRONG });
  assert.ok(reused.blocking.some((f) => f.flag === 'OTP_PEPPER' && f.reason.includes('differ')));
});

test('a real production process exits nonzero when a security flag is missing', () => {
  const result = spawnSync(process.execPath, ['--no-warnings', 'dist/main.js'], {
    cwd: new URL('../', import.meta.url),
    env: { ...process.env, ...SAFE_PROD, OTP_PEPPER: '' },
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), 'SERVER_STARTUP_FAILED');
});
