// R90 / PCM-SEC-01 — D-03: retention deletes expired operational rows only.
// Real migrated schema (DatabaseService), real SQL, no stub. The audit row is the
// canary: it is older than every window and must survive the purge untouched.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { RetentionService, RETENTION_PLAN, PROTECTED_TABLES, assertPlanIsSafe } from '../dist/common/retention.service.js';

const stores = [];
const open = () => {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  return { db: store.database, service: new RetentionService(store) };
};
after(() => stores.forEach((s) => s.close?.()));

const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const seedGuest = (db, id, expiresAt) => db.prepare(
  "INSERT INTO guest_sessions(id,token_hash,company_id,warehouse_id,expires_at,created_at) VALUES(?,?,?,?,?,?)",
).run(id, `hash-${id}`.padEnd(64, 'x'), 'company-1', 'warehouse-company1-main', expiresAt, iso(0));

test('the plan never names a protected table, and the guard proves it', () => {
  assert.ok(RETENTION_PLAN.length >= 5);
  assertPlanIsSafe(RETENTION_PLAN);
  for (const entry of RETENTION_PLAN) assert.equal(PROTECTED_TABLES.includes(entry.table), false, entry.table);
  assert.throws(() => assertPlanIsSafe([{ table: 'audit_log', column: 'created_at', unit: 'iso', days: 1 }]),
    /RETENTION_PROTECTED_TABLE:audit_log/);
  assert.throws(() => assertPlanIsSafe([{ table: 'guest_sessions', column: 'expires_at', unit: 'iso', days: 0 }]),
    /RETENTION_INVALID_WINDOW/);
});

test('an expired operational row is deleted', () => {
  const { db, service } = open();
  seedGuest(db, 'r90-expired', iso(60));
  const before = db.prepare("SELECT count(*) n FROM guest_sessions WHERE id='r90-expired'").get().n;
  assert.equal(before, 1);
  const result = service.purgeExpired(false);
  assert.equal(result.byTable.guest_sessions, 1);
  const afterCount = db.prepare("SELECT count(*) n FROM guest_sessions WHERE id='r90-expired'").get().n;
  assert.equal(afterCount, 0);
});

test('a recent operational row survives', () => {
  const { db, service } = open();
  seedGuest(db, 'r90-fresh', iso(-1));
  service.purgeExpired(false);
  const n = db.prepare("SELECT count(*) n FROM guest_sessions WHERE id='r90-fresh'").get().n;
  assert.equal(n, 1);
});

test('an expired audit_log row is never deleted, however old', () => {
  const { db, service } = open();
  db.prepare("INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json,created_at) VALUES(?,?,?,?,?,?,?)")
    .run('r90-audit', null, 'retention.canary', 'company', 'company-1', '{}', iso(400));
  seedGuest(db, 'r90-expired-2', iso(400));
  const result = service.purgeExpired(false);
  assert.equal(result.byTable.audit_log, undefined, 'audit_log must not even be scanned');
  assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE id='r90-audit'").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM guest_sessions WHERE id='r90-expired-2'").get().n, 0);
  assert.equal(service.protectedCounts().audit_log, 1);
});

test('dryRun reports the exact count and deletes nothing', () => {
  const { db, service } = open();
  seedGuest(db, 'r90-dry-old', iso(90));
  seedGuest(db, 'r90-dry-new', iso(1));
  const result = service.purgeExpired(true);
  assert.equal(result.dryRun, true);
  assert.equal(result.byTable.guest_sessions, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM guest_sessions WHERE id LIKE 'r90-dry-%'").get().n, 2);
  const real = service.purgeExpired(false);
  assert.equal(real.byTable.guest_sessions, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM guest_sessions WHERE id LIKE 'r90-dry-%'").get().n, 1);
});
