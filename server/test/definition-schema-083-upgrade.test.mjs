import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backup, DatabaseSync } from 'node:sqlite';
import { MIGRATIONS, MIGRATION_MANIFEST } from '../dist/database.service.js';
import { definitionJournalFixture, workspace, copy, snapshot } from './fixtures/native-definition-journal.mjs';
import { definitionJournalState } from '../dist/auth/native-definition-reconcile-journal.js';

const cli=fileURLToPath(new URL('../scripts/upgrade-definition-schema-083.mjs',import.meta.url));
const run=(a,b)=>spawnSync(process.execPath,[cli,a,b],{encoding:'utf8'});
const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const stamp='2026-11-24T00:00:00.000Z';

// Round 78: 083 is no longer owner-deferred, so the reviewed copy is produced by
// the unified sequence itself. The offline tool now verifies and copies, and this
// test keeps its original guarantees: source untouched, sealed journal preserved,
// no partial publish, and idempotent re-runs.
test('the unified sequence keeps 083 and applies 084 on the reviewed copy while preserving the sealed journal and source',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alaber-upgrade-083-'));const h=definitionJournalFixture();let db;
 try {
  const a=join(dir,'source.sqlite'),b=join(dir,'reviewed.sqlite'),c=join(dir,'repeated.sqlite');
  const next=copy(h.manifest);next.companies[0].nameEn='Reviewed metadata';
  const command=h.preview(next);const receipt=h.run(command);
  const before=snapshot(h.db),journal=definitionJournalState(h.db,workspace);
  await backup(h.db,a);const original=hash(a);
  let result=run(a,b);assert.equal(result.status,0,result.stderr);assert.equal(hash(a),original);
  assert.equal(JSON.parse(result.stdout).after,84);
  db=new DatabaseSync(b);const upgraded=snapshot(db);
  // Both sides are now the full unified sequence (084 is the tail), so compare exactly.
  assert.deepEqual(upgraded.schema_migrations,before.schema_migrations);
  const {id,checksum}=upgraded.schema_migrations[83];assert.deepEqual({id,checksum},MIGRATION_MANIFEST[83]);
  for(const [table,rows] of Object.entries(before))if(table!=='schema_migrations')assert.deepEqual(upgraded[table],rows,table);
  assert.deepEqual(upgraded.native_definition_reconciliations,[]);assert.deepEqual(upgraded.native_definition_reconcile_chunks,[]);
  assert.deepEqual(definitionJournalState(db,workspace),journal);
  db.exec('PRAGMA foreign_keys=ON');assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  db.close();db=null;
  result=run(b,c);assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).before,84);
  db=new DatabaseSync(c,{readOnly:true});assert.deepEqual(snapshot(db),upgraded);
  assert.equal(run(a,b).status,1);assert.equal(run(a,a).status,2);
  assert.equal(h.run(command).operation_id,receipt.operation_id);
 } finally {db?.close();h.close();rmSync(dir,{recursive:true,force:true});}
});

test('colliding schema rolls back and neither publishes output nor changes input',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alaber-upgrade-conflict-'));const a=join(dir,'source.sqlite'),b=join(dir,'copy.sqlite');
 try {
  // Build a real v82 metadata file by applying the approved 82 migrations only,
  // then pre-create a colliding object so the 083 step must fail inside startup.
  const raw=new DatabaseSync(a);
  raw.exec("PRAGMA foreign_keys=ON;CREATE TABLE schema_migrations(id TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
  for(const migration of MIGRATIONS.slice(0,82)){raw.exec(migration.sql);raw.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(migration.id,createHash('sha256').update(migration.sql).digest('hex'),stamp);}
  raw.exec('CREATE TABLE native_definition_reconciliations (bad TEXT)');
  raw.close();
  const probe=new DatabaseSync(a,{readOnly:true});
  assert.equal(probe.prepare('SELECT count(*) n FROM schema_migrations').get().n,82);probe.close();
  const {DatabaseService}=await import('../dist/database.service.js');
  assert.throws(()=>new DatabaseService(a));
  const after=new DatabaseSync(a,{readOnly:true});
  assert.equal(after.prepare('SELECT count(*) n FROM schema_migrations').get().n,82);
  assert.equal(after.prepare("SELECT count(*) n FROM schema_migrations WHERE id='083_native_definition_reconciliation'").get().n,0);
  assert.equal(after.prepare("SELECT name FROM sqlite_master WHERE name='native_definition_reconcile_chunks'").get(),undefined);
  after.close();
  const original=hash(a);
  assert.equal(run(a,b).status,1);assert.equal(hash(a),original);assert.equal(existsSync(b),false);
 } finally {rmSync(dir,{recursive:true,force:true});}
});
