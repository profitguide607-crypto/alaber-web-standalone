import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SyncService } from '../dist/sync/sync.service.js';
import { SyncDomainApplier } from '../dist/sync/sync-domain-applier.js';

// Conversation/feed metadata only. No business API, transaction or domain writes.
const operation = { operationId: 'private-chat-probe', entityType: 'assistant_message', entityId: 'legacy-chat',
  operation: 'assistant-chat', version: 1, requestHash: 'original-chat-hash', payload: { companyId: 'c1', message: 'private-message-sentinel' } };
const inaccessible = new Proxy({}, { get() { assert.fail('No database or domain dependency access is permitted'); } });
for (const batch of [[operation], [operation, { ...operation, entityType: 'metadata_probe' }], [{ ...operation, entityType: 'metadata_probe' }, operation]]) {
  test(`legacy assistant batch (${batch.map(x => x.entityType).join(',')}) is rejected before registration, idempotency, locks or domain writes`, async () => {
    const service = new SyncService(inaccessible, inaccessible);
    await assert.rejects(service.push('u1', 'd1', batch), e => e.getStatus() === 400 && e.message === 'assistant_message_explicit_send_required');
  });
}
test('direct domain dispatch cannot bypass explicit-only chat policy', () => {
  const domains = new SyncDomainApplier(...Array(11).fill(inaccessible));
  assert.equal(domains.canApplyAtomically(operation), false);
  assert.throws(() => domains.apply('u1', operation), e => e.getStatus() === 400 && e.message === 'assistant_message_explicit_send_required');
});

test('company manager feed excludes old assistant content without deleting records or hiding connection config', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE program_coordinators(program_id TEXT,company_id TEXT);
      CREATE TABLE program_devices(program_id TEXT,device_id TEXT,company_id TEXT,registered_by TEXT,status TEXT);
      CREATE TABLE user_company_access(user_id TEXT,company_id TEXT);
      CREATE TABLE users(id TEXT,status TEXT);
      CREATE TABLE user_company_roles(user_id TEXT,company_id TEXT,role_id TEXT);
      CREATE TABLE role_permissions(role_id TEXT,permission_id TEXT);
      CREATE TABLE permissions(id TEXT,code TEXT);
      CREATE TABLE sync_events(sequence INTEGER PRIMARY KEY,event_id TEXT,entity_type TEXT,entity_id TEXT,
        version INTEGER,payload_json TEXT,deleted INTEGER,actor_user_id TEXT,created_at TEXT,company_id TEXT);
      INSERT INTO program_coordinators VALUES('p1','c1');
      INSERT INTO program_devices VALUES('p1','d1','c1','u1','active');
      INSERT INTO user_company_access VALUES('u1','c1');
      INSERT INTO users VALUES('u1','active');
      INSERT INTO user_company_roles VALUES('u1','c1','role1');
      INSERT INTO permissions VALUES('permission1','companies:manage');
      INSERT INTO role_permissions VALUES('role1','permission1');
    `);
    const insert = db.prepare('INSERT INTO sync_events VALUES(?,?,?,?,?,?,?,?,?,?)');
    insert.run(1, 'old-chat', 'assistant_message', 'chat', 1, JSON.stringify({ message: 'private-message-sentinel' }), 0, 'u1', 'metadata', 'c1');
    insert.run(2, 'config', 'connect_config', 'settings', 1, '{}', 0, 'u1', 'metadata', 'c1');
    insert.run(3, 'other-old-chat', 'assistant_message', 'other-chat', 1, JSON.stringify({ message: 'other-private-sentinel' }), 0, 'u2', 'metadata', 'c1');
    const original = db.prepare('SELECT * FROM sync_events ORDER BY sequence').all();
    const service = new SyncService({ database: db }, inaccessible);
    const result = service.pull('u1', { deviceId: 'd1', cursor: '0', limit: 500 });
    assert.deepEqual(result.entities.map(e => e.eventId), ['config']);
    assert.ok(!JSON.stringify(result).includes('private'));
    assert.deepEqual(db.prepare('SELECT * FROM sync_events ORDER BY sequence').all(), original);
  } finally { db.close(); }
});
