import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SyncService } from '../dist/sync/sync.service.js';

// Transport metadata fixture and a fake counter applier, never a commercial
// service/database/API. Real transaction envelope + SyncService orchestration.
async function fixture(work) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE program_devices(device_id TEXT,company_id TEXT,status TEXT,program_id TEXT,registered_by TEXT);
    CREATE TABLE program_coordinators(program_id TEXT,company_id TEXT);
    CREATE TABLE user_company_access(user_id TEXT,company_id TEXT);
    CREATE TABLE users(id TEXT,status TEXT);
    CREATE TABLE sync_push_idempotency(user_id TEXT,device_id TEXT,operation_id TEXT,request_hash TEXT,result_json TEXT,company_id TEXT,
      PRIMARY KEY(user_id,device_id,operation_id));
    CREATE TABLE sync_entity_locks(scope_key TEXT,entity_type TEXT,entity_id TEXT,owner_token TEXT,lease_until INTEGER,
      acquired_at TEXT,PRIMARY KEY(scope_key,entity_type,entity_id));
    CREATE TABLE sync_events(sequence INTEGER PRIMARY KEY,event_id TEXT,entity_type TEXT,entity_id TEXT,version INTEGER,
      payload_json TEXT,deleted INTEGER,actor_user_id TEXT,device_id TEXT,company_id TEXT,created_at TEXT);
    CREATE TABLE metadata_counter(id TEXT,value INTEGER);
    INSERT INTO program_devices VALUES('device','company','active','program','actor');
    INSERT INTO program_coordinators VALUES('program','company');
    INSERT INTO user_company_access VALUES('actor','company'); INSERT INTO users VALUES('actor','active');
  `);
  const domains = {
    calls: 0, supported: true,
    canApplyAtomically() { return this.supported; },
    apply() {
      this.calls++; db.exec('BEGIN IMMEDIATE');
      db.prepare('INSERT INTO metadata_counter VALUES(?,?)').run('probe', this.calls);
      db.exec('COMMIT'); return { metadataOnly: true };
    },
  };
  const service = new SyncService({ database: db }, domains);
  const operation = { operationId: 'metadata-operation', entityType: 'metadata_probe', entityId: 'probe',
    operation: 'update', version: 1, requestHash: 'metadata-request', payload: { companyId: 'company' } };
  const count = name => db.prepare(`SELECT count(*) n FROM ${name}`).get().n;
  try { await work({ db, domains, service, operation, count }); } finally { db.close(); }
}

test('the actual push coordinator commits counter effect, feed and ack once across a lost response retry', () => fixture(async ({ service, domains, operation, count }) => {
  const first = await service.push('actor', 'device', [operation]);
  const retry = await service.push('actor', 'device', [operation]);
  assert.deepEqual(retry, first); assert.equal(domains.calls, 1);
  for (const table of ['metadata_counter', 'sync_events', 'sync_push_idempotency']) assert.equal(count(table), 1);
  assert.equal(count('sync_entity_locks'), 0);
}));

test('ack persistence failure after a service commit leaves no effect/event and retry is safe', () => fixture(async ({ db, service, domains, operation, count }) => {
  db.exec("CREATE TRIGGER stop_ack BEFORE INSERT ON sync_push_idempotency BEGIN SELECT RAISE(ABORT,'metadata_ack_failed'); END;");
  await assert.rejects(service.push('actor', 'device', [operation]), /metadata_ack_failed/);
  for (const table of ['metadata_counter', 'sync_events', 'sync_push_idempotency', 'sync_entity_locks']) assert.equal(count(table), 0);
  db.exec('DROP TRIGGER stop_ack');
  const result = await service.push('actor', 'device', [operation]);
  assert.equal(result.accepted.length, 1); assert.equal(domains.calls, 2);
  for (const table of ['metadata_counter', 'sync_events', 'sync_push_idempotency']) assert.equal(count(table), 1);
}));

test('event persistence failure rolls back the fake effect before acknowledgement and releases the entity lease', () => fixture(async ({ db, service, operation, count }) => {
  db.exec("CREATE TRIGGER stop_event BEFORE INSERT ON sync_events BEGIN SELECT RAISE(ABORT,'metadata_event_failed'); END;");
  await assert.rejects(service.push('actor', 'device', [operation]), /metadata_event_failed/);
  for (const table of ['metadata_counter', 'sync_events', 'sync_push_idempotency', 'sync_entity_locks']) assert.equal(count(table), 0);
}));

test('unsupported asynchronous path is refused before the applier is ever invoked', () => fixture(async ({ service, domains, operation, count }) => {
  domains.supported = false;
  await assert.rejects(service.push('actor', 'device', [operation]), /sync_async_domain_requires_canonical_endpoint/);
  assert.equal(domains.calls, 0);
  for (const table of ['metadata_counter', 'sync_events', 'sync_push_idempotency', 'sync_entity_locks']) assert.equal(count(table), 0);
}));
