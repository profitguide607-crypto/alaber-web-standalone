import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { atomicSyncCommit } from '../dist/sync/sync-atomic-commit.js';
import { SyncDomainApplier } from '../dist/sync/sync-domain-applier.js';

// Isolated metadata counters/receipts only. No workspace, real domain service,
// API, financial record, customer, cart, inventory or business test is executed.
function fixture(work) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE metadata_effect(id TEXT PRIMARY KEY,value INTEGER); CREATE TABLE metadata_ack(id TEXT PRIMARY KEY);');
  const original = db.exec;
  const effect = () => db.prepare('INSERT INTO metadata_effect VALUES(?,?)').run('probe', 1);
  const ack = () => db.prepare('INSERT INTO metadata_ack VALUES(?)').run('probe');
  const count = table => db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
  try { work({ db, effect, ack, count }); }
  finally { assert.equal(db.exec, original); db.close(); }
}

test('synchronous effect and acknowledgement commit together with service transaction calls unchanged', () => fixture(({ db, effect, ack, count }) => {
  const saved = atomicSyncCommit(db, () => {
    db.exec('BEGIN IMMEDIATE'); effect(); db.exec('COMMIT'); return { value: 1 };
  }, result => { ack(); return result; });
  assert.deepEqual(saved, { value: 1 }); assert.equal(count('metadata_effect'), 1); assert.equal(count('metadata_ack'), 1);
}));

test('failure after domain COMMIT but before acknowledgement rolls back the effect', () => fixture(({ db, effect, count }) => {
  assert.throws(() => atomicSyncCommit(db, () => {
    db.exec('BEGIN IMMEDIATE'); effect(); db.exec('COMMIT'); return 1;
  }, () => { throw new Error('ack-write-failed'); }), /ack-write-failed/);
  assert.equal(count('metadata_effect'), 0); assert.equal(count('metadata_ack'), 0);
}));

test('failure inside a service transaction does not persist an effect or an ack', () => fixture(({ db, effect, ack, count }) => {
  assert.throws(() => atomicSyncCommit(db, () => {
    db.exec('BEGIN IMMEDIATE');
    try { effect(); throw new Error('domain-failed'); } catch (error) { db.exec('ROLLBACK'); throw error; }
  }, ack), /domain-failed/);
  assert.equal(count('metadata_effect'), 0); assert.equal(count('metadata_ack'), 0);
}));

test('existing command-local savepoints and recoverable nested rollbacks preserve original semantics', () => fixture(({ db, effect, ack, count }) => {
  atomicSyncCommit(db, () => {
    db.exec('BEGIN'); db.exec('SAVEPOINT command_effect'); effect();
    db.exec('ROLLBACK TO command_effect'); db.exec('RELEASE command_effect');
    db.exec('BEGIN IMMEDIATE'); effect(); db.exec('ROLLBACK');
    db.exec('END TRANSACTION'); return 'no-effect';
  }, ack);
  assert.equal(count('metadata_effect'), 0); assert.equal(count('metadata_ack'), 1);
}));

test('multiple synchronous service commits remain inside one atomic envelope', () => fixture(({ db, effect, ack, count }) => {
  assert.throws(() => atomicSyncCommit(db, () => {
    db.exec('BEGIN IMMEDIATE'); effect(); db.exec('COMMIT');
    db.exec('BEGIN IMMEDIATE'); db.prepare('UPDATE metadata_effect SET value=2').run(); db.exec('COMMIT');
  }, () => { ack(); throw new Error('fail-after-ack'); }), /fail-after-ack/);
  assert.equal(count('metadata_effect'), 0); assert.equal(count('metadata_ack'), 0);
}));

test('async callbacks are rejected before invocation and custom thenables cannot commit', () => fixture(({ db, effect, ack, count }) => {
  let called = false;
  assert.throws(() => atomicSyncCommit(db, async () => { called = true; effect(); }, ack), /requires_synchronous/);
  assert.equal(called, false);
  assert.throws(() => atomicSyncCommit(db, () => { effect(); return { then() {} }; }, ack), /requires_synchronous/);
  assert.equal(count('metadata_effect'), 0);
}));

test('unbalanced service transaction is rolled back and the connection remains usable', () => fixture(({ db, effect, ack, count }) => {
  assert.throws(() => atomicSyncCommit(db, () => { db.exec('BEGIN'); effect(); }, ack), /transaction_unbalanced/);
  assert.equal(count('metadata_effect'), 0);
  atomicSyncCommit(db, effect, ack); assert.equal(count('metadata_effect'), 1); assert.equal(count('metadata_ack'), 1);
}));

test('outer transaction ownership is not stolen or rolled back', () => fixture(({ db, effect, ack, count }) => {
  db.exec('BEGIN IMMEDIATE'); effect();
  assert.throws(() => atomicSyncCommit(db, () => 1, ack), /within a transaction/);
  assert.equal(count('metadata_effect'), 1); db.exec('ROLLBACK'); assert.equal(count('metadata_effect'), 0);
}));

test('reentrant scope, bare COMMIT and compound transaction control fail closed', () => fixture(({ db, effect, ack, count }) => {
  assert.throws(() => atomicSyncCommit(db, () => atomicSyncCommit(db, effect, ack), ack), /reentrant/);
  assert.throws(() => atomicSyncCommit(db, () => db.exec('COMMIT'), ack), /without_begin/);
  assert.throws(() => atomicSyncCommit(db, () => db.exec('BEGIN; COMMIT;'), ack), /compound_transaction/);
  assert.throws(() => atomicSyncCommit(db, () => db.exec("UPDATE metadata_effect SET value=2; COMMIT;"), ack), /compound_sql/);
  assert.equal(count('metadata_ack'), 0);
}));

test('comment-prefixed control and opaque exec cannot escape the envelope', () => fixture(({ db, effect, ack, count }) => {
  for (const sql of ['/* hidden */ COMMIT', '-- hidden\nCOMMIT', 'PRAGMA foreign_keys=OFF']) {
    assert.throws(() => atomicSyncCommit(db, () => { effect(); db.exec(sql); }, ack), /exec_statement_unsupported/);
    assert.equal(count('metadata_effect'), 0); assert.equal(count('metadata_ack'), 0);
  }
}));

test('connection method descriptors are restored exactly after success and failure', () => fixture(({ db, effect, ack }) => {
  const descriptor = Object.getOwnPropertyDescriptor(db, 'exec');
  atomicSyncCommit(db, effect, ack); assert.deepEqual(Object.getOwnPropertyDescriptor(db, 'exec'), descriptor);
  assert.throws(() => atomicSyncCommit(db, () => { throw new Error('stop'); }, ack), /stop/);
  assert.deepEqual(Object.getOwnPropertyDescriptor(db, 'exec'), descriptor);
}));

test('audited domain allowlist excludes network/assistant and unknown operations before dispatch', () => {
  const prototype = SyncDomainApplier.prototype;
  for (const entityType of ['connect_config', 'assistant_message', 'unknown_future_domain']) {
    assert.equal(prototype.canApplyAtomically({ entityType }), false);
  }
  for (const entityType of ['inventory_receipt', 'warehouse', 'order', 'bank_account', 'admin_product', 'cost_access']) {
    assert.equal(prototype.canApplyAtomically({ entityType }), true);
  }
});
