import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';

test('HTTP security config preserves a 1 MiB request cap and disables credentialed CORS', () => {
  const config = getHttpSecurityConfig({ NODE_ENV: 'test' });
  assert.equal(config.bodyLimit, 1024 * 1024);
  assert.equal(config.cors.credentials, false);
  assert.deepEqual(config.cors.origin, ['http://localhost:3000', 'http://localhost:5173']);
});

test('production HTTP config requires explicit CORS origins and accepts only the configured list', () => {
  assert.throws(() => getHttpSecurityConfig({ NODE_ENV: 'production' }), /CORS_ORIGINS/);
  const config = getHttpSecurityConfig({ NODE_ENV: 'production', CORS_ORIGINS: 'https://shop.example, https://admin.example ' });
  assert.deepEqual(config.cors.origin, ['https://shop.example', 'https://admin.example']);
  assert.equal(config.cors.credentials, false);
});

test('binds loopback in development and all interfaces only in production', async () => {
  const { getListenHost } = await import('../dist/http/security-config.js');
  assert.equal(getListenHost({ NODE_ENV: 'development' }), '127.0.0.1');
  assert.equal(getListenHost({ NODE_ENV: 'test' }), '127.0.0.1');
  assert.equal(getListenHost({ NODE_ENV: 'production' }), '0.0.0.0');
  assert.equal(getListenHost({ NODE_ENV: 'production', HOST: '10.0.0.5' }), '10.0.0.5');
  assert.equal(getListenHost({}), '127.0.0.1');
});
