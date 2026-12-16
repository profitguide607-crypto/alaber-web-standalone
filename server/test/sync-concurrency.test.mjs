import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';

process.env.AUTH_JWT_SECRET = 'sync-concurrency-test-secret-with-more-than-32-bytes';
const databasePath = join(tmpdir(), `alaber-sync-concurrency-${process.pid}.sqlite`);
process.env.SQLITE_DATABASE_PATH = databasePath;

const [{ AppModule }, { DatabaseService }, { SyncDomainApplier }, { getHttpSecurityConfig }] = await Promise.all([
  import('../dist/app.module.js'),
  import('../dist/database.service.js'),
  import('../dist/sync/sync-domain-applier.js'),
  import('../dist/http/security-config.js'),
]);
const { grantCompanyRole } = await import('./company-role-fixtures.mjs');

async function startApp() {
  const security = getHttpSecurityConfig({ NODE_ENV: 'test' });
  const app = await NestFactory.create(
    AppModule,
    new FastifyAdapter({ bodyLimit: security.bodyLimit }),
    { logger: false, rawBody: true },
  );
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableCors(security.cors);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  return { app, base: `http://127.0.0.1:${address.port}/v1` };
}

const first = await startApp();
const second = await startApp();
const db = first.app.get(DatabaseService).database;
const secondDb = second.app.get(DatabaseService).database;

// Force both requests to overlap while retaining independent HTTP and SQLite connections.
for (const app of [first.app, second.app]) {
  const applier = app.get(SyncDomainApplier);
  const original = applier.apply.bind(applier);
  applier.apply = async (...args) => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return original(...args);
  };
}

async function request(base, path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const body = JSON.parse(await response.text());
  return { response, body };
}

const registration = await request(first.base, '/auth/register', {
  method: 'POST',
  body: JSON.stringify({ email: 'sync-concurrency@example.test', displayName: 'Sync Concurrency', password: 'secure-password-123' }),
});
assert.equal(registration.response.status, 201, JSON.stringify(registration.body));
const headers = { authorization: `Bearer ${registration.body.accessToken}` };
const userId = db.prepare("SELECT id FROM users WHERE email='sync-concurrency@example.test'").get().id;
grantCompanyRole(db, userId, 'role-admin', 'company-1');
const registeredDevice = await request(first.base, '/devices/register', {
  method: 'POST', headers,
  body: JSON.stringify({
    programId: 'sync-concurrency', deviceId: 'concurrency-device',
    role: 'main_server', companyId: 'company-1',
  }),
});
assert.equal(registeredDevice.response.status, 201, JSON.stringify(registeredDevice.body));

function operation(operationId, entityId, requestHash) {
  return {
    operationId,
    entityType: 'address',
    entityId,
    operation: 'upsert',
    version: 1,
    requestHash,
    payload: {
      id: entityId,
      recipient: 'Concurrent recipient',
      phone: '+967700000001',
      countryCode: 'YE',
      city: 'Sana’a',
      addressLine: 'Lock test street',
    },
  };
}

const concurrentBody = (op) => ({ deviceId: 'concurrency-device', operations: [op] });

test('rejects concurrent legacy address pushes across independent DB connections and cleans locks', async () => {
  const [left, right] = await Promise.all([
    request(first.base, '/sync/push', { method: 'POST', headers, body: JSON.stringify(concurrentBody(operation('op-concurrent-a', 'address-concurrent', 'hash-a'))) }),
    request(second.base, '/sync/push', { method: 'POST', headers, body: JSON.stringify(concurrentBody(operation('op-concurrent-b', 'address-concurrent', 'hash-b'))) }),
  ]);
  assert.equal(left.response.status, 400, JSON.stringify(left.body));
  assert.equal(right.response.status, 400, JSON.stringify(right.body));
  assert.equal(left.body.message, 'address_outbox_requires_canonical_endpoint_and_legacy_review');
  assert.equal(right.body.message, 'address_outbox_requires_canonical_endpoint_and_legacy_review');

  const sideEffects = db.prepare('SELECT id FROM customer_addresses WHERE id=?').all('address-concurrent');
  assert.equal(sideEffects.length, 0);
  const events = db.prepare('SELECT version FROM sync_events WHERE entity_type=? AND entity_id=? ORDER BY version').all('address', 'address-concurrent');
  assert.deepEqual(events.map((row) => row.version), []);
  assert.equal(db.prepare('SELECT count(*) AS count FROM sync_entity_locks').get().count, 0);
  assert.equal(secondDb.prepare('SELECT count(*) AS count FROM sync_entity_locks').get().count, 0);
});

test('rejects a legacy address without mutating an existing expired lease', async () => {
  db.prepare(`INSERT INTO sync_entity_locks(scope_key,entity_type,entity_id,owner_token,lease_until)
    VALUES(?,?,?,?,unixepoch('now')-1)`).run('user:' + db.prepare("SELECT id FROM users WHERE email='sync-concurrency@example.test'").get().id,
    'address', 'address-expired-lease', 'dead-process-token');
  const result = await request(first.base, '/sync/push', {
    method: 'POST', headers,
    body: JSON.stringify(concurrentBody(operation('op-expired-lease', 'address-expired-lease', 'hash-expired'))),
  });
  assert.equal(result.response.status, 400, JSON.stringify(result.body));
  assert.equal(result.body.message, 'address_outbox_requires_canonical_endpoint_and_legacy_review');
  assert.equal(db.prepare('SELECT count(*) AS count FROM sync_entity_locks WHERE entity_id=?').get('address-expired-lease').count, 1);
});

after(async () => {
  await first.app.close();
  await second.app.close();
  rmSync(databasePath, { force: true });
});
