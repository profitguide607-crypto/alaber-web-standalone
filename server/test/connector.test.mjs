import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { ConnectorService, safeConnectorErrorCode } from '../dist/connectors/connector.service.js';
import { DatabaseService } from '../dist/database.service.js';

const stores = [];
function fixture() { const store = new DatabaseService(':memory:'); stores.push(store); return new ConnectorService(store); }
function fixtureWithStore() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  return { connector: new ConnectorService(store), store };
}
afterEach(() => {
  while (stores.length) stores.pop().onModuleDestroy();
  for (const key of ['EXTERNAL_CONNECTOR_ENABLED', 'EXTERNAL_CONNECTOR_BASE_URL', 'EXTERNAL_CONNECTOR_ALLOWED_HOSTS', 'EXTERNAL_CONNECTOR_API_KEY']) delete process.env[key];
});

test('connector is disabled by default and planning is idempotent', () => {
  const connector = fixture();
  assert.equal(connector.status().enabled, false);
  assert.equal(connector.status().verified, false);
  assert.equal(connector.status().operational, false);
  const first = connector.plan('catalog/pull', 'connector-key-000001', '{"page":1}');
  const retry = connector.plan('catalog/pull', 'connector-key-000001', '{"page":1}');
  assert.equal(first.status, 'planned'); assert.equal(retry.repeated, true); assert.equal(retry.runId, first.runId);
  assert.throws(() => connector.plan('catalog/pull', 'connector-key-000001', '{"page":2}'));
});

test('connector never calls an external provider when configuration is incomplete', async () => {
  const connector = fixture();
  await assert.rejects(() => connector.execute('catalog/pull', 'connector-key-000002'), /not enabled and configured/);
});

test('connector requires an exact host allowlist before reporting configured or sending its bearer key', async () => {
  const connector = fixture();
  Object.assign(process.env, {
    EXTERNAL_CONNECTOR_ENABLED: 'true',
    EXTERNAL_CONNECTOR_BASE_URL: 'https://connector.example.test/v1',
    EXTERNAL_CONNECTOR_API_KEY: 'must-not-be-sent',
    EXTERNAL_CONNECTOR_ALLOWED_HOSTS: 'other.example.test',
  });
  assert.equal(connector.status().configured, false);
  await assert.rejects(() => connector.execute('catalog/pull', 'connector-key-000003'), /not enabled and configured/);
  process.env.EXTERNAL_CONNECTOR_ALLOWED_HOSTS = 'connector.example.test';
  assert.equal(connector.status().configured, true);
  assert.equal(connector.status().verified, false);
  assert.equal(connector.status().operational, false);
});

test('connector rejects unsafe operation paths, invalid or oversized JSON, and retry counts before planning', async () => {
  const { connector, store } = fixtureWithStore();
  const key = 'connector-key-000004';
  assert.throws(() => connector.plan('../admin', key, '{}'), /operation is invalid/);
  assert.throws(() => connector.plan('catalog/../admin', key, '{}'), /operation is invalid/);
  assert.throws(() => connector.plan('catalog//pull', key, '{}'), /operation is invalid/);
  assert.throws(() => connector.plan('catalog/pull', key, '{bad json}'), /valid JSON/);
  assert.throws(() => connector.plan('catalog/pull', key, JSON.stringify({ value: 'x'.repeat(1_048_577) })), /too large/);
  await assert.rejects(() => connector.execute('catalog/pull', key, '{}', 0), /integer from 1 to 5/);
  await assert.rejects(() => connector.execute('catalog/pull', key, '{}', 6), /integer from 1 to 5/);
  const { count } = store.database.prepare('SELECT COUNT(*) AS count FROM connector_sync_runs').get();
  assert.equal(count, 0);
});

test('connector stores only safe error codes and never a provider error message', () => {
  const secret = 'Bearer private-api-key https://user:password@provider.example/?token=secret';
  assert.equal(safeConnectorErrorCode(new Error(secret)), 'connector_request_failed');
  assert.equal(safeConnectorErrorCode(new Error('http_502')), 'http_502');
  assert.equal(safeConnectorErrorCode(new Error('request timed out')), 'request_timeout');
});
