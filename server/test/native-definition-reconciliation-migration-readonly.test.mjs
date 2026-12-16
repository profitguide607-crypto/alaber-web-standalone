import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseService, MIGRATIONS } from '../dist/database.service.js';

test('a real v82 metadata file upgrades through the unified sequence without changing accounts, verifiers or scopes',()=>{
 const directory=mkdtempSync(join(tmpdir(),'alaber-native-identity-migration-'));
 const file=join(directory,'metadata.sqlite');let raw,store;
 try{
  raw=new DatabaseSync(file);raw.exec(`PRAGMA foreign_keys=ON;CREATE TABLE schema_migrations(id TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  const previous=MIGRATIONS.filter(m=>m.id<'083_native_definition_reconciliation');assert.equal(previous.length,82);
  for(const migration of previous){raw.exec(migration.sql);raw.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.id,createHash('sha256').update(migration.sql).digest('hex'),'2026-11-14T00:00:00.000Z');}
  raw.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('old-account','old-login','public-preservation-only','Existing identity','active')").run();
  raw.prepare("INSERT INTO account_contacts(user_id,email,phone) VALUES('old-account','contact@example.invalid','+967700000002')").run();
  const tables=['users','account_contacts','user_company_roles','user_company_access','companies','accounts','warehouses','account_currency_support','native_identity_imports','roles','role_permissions','native_definition_chunks','native_definition_imports','native_permission_imports','native_permission_reconciliations','native_identity_reconciliations','schema_migrations'];
  const before=Object.fromEntries(tables.map(t=>[t,raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
  raw.close();raw=null;store=new DatabaseService(file);
  for(const table of tables.filter(t=>t!=='schema_migrations'))assert.deepEqual(store.database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),before[table]);
  assert.deepEqual(store.database.prepare("SELECT * FROM schema_migrations WHERE id<'083_native_definition_reconciliation' ORDER BY rowid").all(),before.schema_migrations);
  // Round 78: 083 is part of the unified sequence, so boot completes the 83rd step.
  assert.ok(store.database.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get());

  assert.equal(store.database.prepare('SELECT count(*) n FROM schema_migrations').get().n,MIGRATIONS.length);
  for(const table of ['orders','sales_invoices','journal_entries'])assert.equal(store.database.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
  assert.equal(store.database.prepare("SELECT count(*) n FROM permissions WHERE code IN ('orders:create','screen:bank-accounts','screen:customers','screen:local-data')").get().n,4);
  assert.deepEqual(store.database.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{if(raw)raw.close();if(store)store.onModuleDestroy();rmSync(directory,{recursive:true,force:true});}
});
