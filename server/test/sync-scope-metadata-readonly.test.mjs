import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SyncService } from '../dist/sync/sync.service.js';
import { SyncController } from '../dist/sync/sync.controller.js';

// Synthetic authorization/feed metadata only, not a workspace or a business
// database. No domain service, API write, order, stock, sale, payment or journal.
function fixture(run) {
  const db = new DatabaseSync(':memory:');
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
    CREATE TABLE sync_push_idempotency(user_id TEXT,device_id TEXT,operation_id TEXT,company_id TEXT,result_json TEXT);
    CREATE TABLE sync_conflict_resolutions(conflict_id TEXT PRIMARY KEY,user_id TEXT,resolution TEXT,
      company_id TEXT,resolved_at TEXT);
    INSERT INTO program_coordinators VALUES('p1','c1'),('p2','c2');
    INSERT INTO program_devices VALUES('p1','d1','c1','u1','active'),('p1','d2','c1','u1','active'),
      ('p2','d3','c2','u1','active');
    INSERT INTO user_company_access VALUES('u1','c1'),('u1','c2'),('u2','c1');
    INSERT INTO users VALUES('u1','active'),('u2','active');
  `);
  const sync = new SyncService({ database: db }, { apply() { assert.fail('No business writes permitted'); } });
  const conflict = (user = 'u1', device = 'd1', company = 'c1', status = 'conflict') =>
    db.prepare('INSERT INTO sync_push_idempotency VALUES(?,?,?,?,?)').run(user, device, 'same-op', company, JSON.stringify({ status }));
  const event = (sequence, type, actor, company, version = 1) =>
    db.prepare('INSERT INTO sync_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      sequence, `e${sequence}`, type, 'same-entity', version, '{}', 0, actor, 'metadata-only', company);
  try { return run({ db, sync, conflict, event }); } finally { db.close(); }
}

test('pull scopes cart metadata to actor AND registered company, keeping personal addresses private', () => fixture(({ sync, event }) => {
  event(1, 'cart_line', 'u1', 'c1'); event(2, 'cart_line', 'u1', 'c2');
  event(3, 'cart_line', 'u2', 'c1'); event(4, 'cart_line', 'u1', null);
  event(5, 'address', 'u1', null); event(6, 'address', 'u2', null);
  assert.deepEqual(sync.pull('u1', { deviceId: 'd1' }).entities.map(x => x.eventId), ['e1', 'e5']);
  assert.deepEqual(sync.pull('u1', { deviceId: 'd3' }).entities.map(x => x.eventId), ['e2', 'e5']);
}));

test('latest version excludes unowned legacy company records and other actors personal carts without deleting them', () => fixture(({ db, sync, event }) => {
  event(1, 'cart_line', 'u1', 'c1', 1); event(2, 'cart_line', 'u2', 'c1', 99);
  event(3, 'cart_line', 'u1', null, 100); event(4, 'cart_line', 'u1', 'c2', 101);
  assert.equal(sync.latestEvent('u1', { entityType: 'cart_line', entityId: 'same-entity' }, 'c1').version, 1);
  event(5, 'warehouse', 'u1', null, 88);
  assert.equal(sync.latestEvent('u1', { entityType: 'warehouse', entityId: 'same-entity' }, 'c1'), undefined);
  const rows = db.prepare('SELECT event_id FROM sync_events ORDER BY sequence').all();
  assert.deepEqual(rows.map(row => row.event_id), ['e1', 'e2', 'e3', 'e4', 'e5']);
}));

test('pull rejects malformed cursors and invalid limits before any database access', () => {
  const sync = new SyncService({ get database() { assert.fail('Must reject before DB access'); } }, {});
  for (const cursor of ['-1', '01', '1.1', '1e2', '', 'NaN', '9007199254740992']) {
    assert.throws(() => sync.pull('u1', { deviceId: 'd1', cursor }), e => e.getStatus() === 400);
  }
  for (const limit of [0, -1, 501, 1.2, Infinity]) {
    assert.throws(() => sync.pull('u1', { deviceId: 'd1', limit }), e => e.getStatus() === 400);
  }
});

test('valid page limits and safe cursor boundaries retain deterministic cursor progression', () => fixture(({ sync, event }) => {
  event(1, 'address', 'u1', null); event(2, 'address', 'u1', null);
  const page = sync.pull('u1', { deviceId: 'd1', cursor: '0', limit: 1 });
  assert.equal(page.cursor, '1'); assert.equal(page.hasMore, true);
  assert.equal(sync.pull('u1', { deviceId: 'd1', cursor: '9007199254740991', limit: 500 }).cursor, '9007199254740991');
}));

test('resolution keys isolate identical operation IDs by account and device, preserving legacy metadata', () => fixture(({ db, sync, conflict }) => {
  db.prepare('INSERT INTO sync_conflict_resolutions VALUES(?,?,?,?,?)').run('same-op', 'legacy-owner', 'remote', 'legacy-company', 'unchanged');
  conflict(); conflict('u1', 'd2'); conflict('u2', 'd1');
  for (const [user, device] of [['u1', 'd1'], ['u1', 'd2'], ['u2', 'd1']]) {
    assert.equal(sync.resolve(user, { conflictId: 'same-op', deviceId: device, resolution: 'local' }).status, 'recorded');
  }
  const rows = db.prepare('SELECT * FROM sync_conflict_resolutions').all();
  assert.equal(rows.length, 4); assert.equal(new Set(rows.map(x => x.conflict_id)).size, 4);
  assert.equal(rows.find(x => x.conflict_id === 'same-op').resolved_at, 'unchanged');
  assert.ok(rows.filter(x => x.conflict_id !== 'same-op').every(x => /^scoped:v2:[a-f0-9]{64}$/.test(x.conflict_id)));
}));

test('legacy resolution without device remains supported only when unambiguous', () => fixture(({ sync, conflict }) => {
  conflict();
  assert.equal(sync.resolve('u1', { conflictId: 'same-op', resolution: 'remote' }).status, 'recorded');
  conflict('u1', 'd2');
  assert.throws(() => sync.resolve('u1', { conflictId: 'same-op', resolution: 'local' }), /sync_conflict_device_required/);
}));

test('accepted operations, invalid metadata and another account cannot become conflict resolutions', () => fixture(({ db, sync, conflict }) => {
  conflict('u1', 'd1', 'c1', 'accepted');
  assert.throws(() => sync.resolve('u1', { conflictId: 'same-op', resolution: 'local' }), /sync_operation_is_not_conflicted/);
  assert.throws(() => sync.resolve('u2', { conflictId: 'same-op', resolution: 'local' }), e => e.getStatus() === 404);
  db.prepare("UPDATE sync_push_idempotency SET result_json='not-json'").run();
  assert.throws(() => sync.resolve('u1', { conflictId: 'same-op', resolution: 'local' }), /sync_conflict_record_invalid/);
  assert.equal(db.prepare('SELECT count(*) n FROM sync_conflict_resolutions').get().n, 0);
}));

test('device revocation, lost membership and company mismatch block resolution writes', () => fixture(({ db, sync, conflict }) => {
  conflict(); const body = { conflictId: 'same-op', resolution: 'local' };
  db.prepare("UPDATE program_devices SET status='revoked' WHERE device_id='d1'").run();
  assert.throws(() => sync.resolve('u1', body), e => e.getStatus() === 403);
  db.prepare("UPDATE program_devices SET status='active' WHERE device_id='d1'").run();
  db.prepare("DELETE FROM user_company_access WHERE user_id='u1' AND company_id='c1'").run();
  assert.throws(() => sync.resolve('u1', body), e => e.getStatus() === 403);
  db.prepare("INSERT INTO user_company_access VALUES('u1','c1')").run();
  db.prepare("UPDATE sync_push_idempotency SET company_id='c2'").run();
  assert.throws(() => sync.resolve('u1', body), /sync_conflict_company_mismatch/);
  assert.equal(db.prepare('SELECT count(*) n FROM sync_conflict_resolutions').get().n, 0);
}));

test('repeated resolution updates only the same scoped metadata row', () => fixture(({ db, sync, conflict }) => {
  conflict(); const body = { conflictId: 'same-op', deviceId: 'd1', resolution: 'local' };
  sync.resolve('u1', body); sync.resolve('u1', { ...body, resolution: 'remote' });
  const rows = db.prepare('SELECT * FROM sync_conflict_resolutions').all();
  assert.equal(rows.length, 1); assert.equal(rows[0].resolution, 'remote');
  assert.equal(rows[0].user_id, 'u1'); assert.equal(rows[0].company_id, 'c1');
}));

test('a pre-existing mismatched owner at the scoped key is never overwritten', () => fixture(({ db, sync, conflict }) => {
  conflict(); const body = { conflictId: 'same-op', deviceId: 'd1', resolution: 'local' };
  sync.resolve('u1', body);
  db.prepare("UPDATE sync_conflict_resolutions SET user_id='protected-owner'").run();
  assert.throws(() => sync.resolve('u1', { ...body, resolution: 'remote' }), /sync_conflict_resolution_scope_mismatch/);
  const row = db.prepare('SELECT * FROM sync_conflict_resolutions').get();
  assert.equal(row.user_id, 'protected-owner'); assert.equal(row.resolution, 'local');
}));

test('controller binds resolution lookup to the device proof already checked by its guard', () => {
  const calls = [];
  const controller = new SyncController({ resolve(user, body) { calls.push({ user, body }); return body; } });
  const result = controller.resolve({ userId: 'u1', headers: { 'x-alaber-device': 'd1' } },
    { conflictId: 'same-op', resolution: 'local' });
  assert.equal(result.deviceId, 'd1'); assert.equal(calls[0].user, 'u1');
});
