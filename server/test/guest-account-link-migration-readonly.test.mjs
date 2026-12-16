import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseService, MIGRATIONS, MIGRATION_MANIFEST } from '../dist/database.service.js';

// Upgrade a scratch v76 identity-only DB, not any user workspace. No orders,
// catalog fixtures, journals, financial records or business API calls.
test('077 upgrades v76 metadata without changing IDs, hashes, customers or any applied migration fingerprint', () => {
  const folder = mkdtempSync(join(tmpdir(), 'alaber-guest-link-migration-'));
  const file = join(folder, 'identity-metadata.sqlite'); let raw, store;
  try {
    raw = new DatabaseSync(file); raw.exec('PRAGMA foreign_keys=ON');
    raw.exec("CREATE TABLE schema_migrations(id TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
    const previous = MIGRATIONS.filter(m => m.id < '077_guest_account_links');
    assert.equal(previous.length, 76);
    for (const m of previous) {
      raw.exec(m.sql);
      raw.prepare('INSERT INTO schema_migrations(id,checksum) VALUES(?,?)')
        .run(m.id, createHash('sha256').update(m.sql).digest('hex'));
    }
    raw.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('existing-identity','existing@example.invalid','public-non-login-preservation-vector','Existing metadata','active')").run();
    const hash = createHash('sha256').update(randomBytes(32)).digest('hex');
    raw.prepare(`INSERT INTO guest_sessions(id,token_hash,company_id,warehouse_id,expires_at)
      VALUES('existing-guest-session',?,'company-1','warehouse-company1-main','2099-01-01T00:00:00.000Z')`).run(hash);
    const before = Object.fromEntries(['users', 'customers', 'guest_sessions', 'user_company_roles', 'schema_migrations'].map(t => [t, raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
    raw.close(); raw = null;
    store = new DatabaseService(file); const db = store.database;
    for (const table of ['users', 'customers', 'guest_sessions', 'user_company_roles']) {
      assert.deepEqual(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(), before[table]);
    }
    assert.deepEqual(db.prepare("SELECT * FROM schema_migrations WHERE id<'077_guest_account_links' ORDER BY rowid").all(), before.schema_migrations);
    assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get().n, MIGRATION_MANIFEST.length);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 0);
    // Scope cannot be forged even by a future application bug; FK and trigger
    // prevent joining a guest in one company to another company's ownership edge.
    assert.throws(() => db.prepare(`INSERT INTO guest_account_links(guest_session_id,user_id,company_id,warehouse_id,operation_id,request_hash,response_json)
      VALUES('existing-guest-session','existing-identity','company-2','warehouse-company2-main','public-operation-id-1',?,'{}')`)
      .run('a'.repeat(64)), /scope_mismatch/);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 0);
    for (const table of ['products', 'orders', 'sales_invoices', 'journal_entries', 'cart_items']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    store.onModuleDestroy(); store = new DatabaseService(file);
    assert.equal(store.database.prepare('SELECT count(*) n FROM schema_migrations').get().n, MIGRATION_MANIFEST.length);
    assert.deepEqual(store.database.prepare('SELECT * FROM users ORDER BY rowid').all(), before.users);
  } finally {
    if (raw) raw.close(); if (store) store.onModuleDestroy(); rmSync(folder, {recursive: true, force: true});
  }
});
