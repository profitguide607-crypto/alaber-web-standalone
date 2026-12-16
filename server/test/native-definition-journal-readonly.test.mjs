import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseService,MIGRATIONS,MIGRATION_MANIFEST,validateMigrationHistory } from '../dist/database.service.js';
import { definitionJournalState } from '../dist/auth/native-definition-reconcile-journal.js';
import { currentNativeDefinitionManifest } from '../dist/auth/native-definition-reconcile-storage.js';
import { definitionJournalFixture,workspace,copy,snapshot,noBusiness } from './fixtures/native-definition-journal.mjs';
const scope='native-definition-reconcile-journal-v1:'+workspace;
const altered=h=>{const next=copy(h.manifest);next.companies[0].nameEn='Explicitly revised company';next.accounts[1].nameEn='Explicitly revised inventory';return next;};
const record=h=>h.db.prepare('SELECT * FROM idempotency_records WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(scope);
// Round 78: 083 is part of the unified sequence, so its tables exist on every boot.
const present083=db=>assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name IN ('native_definition_reconciliations','native_definition_reconcile_chunks')").get());

test('actual DatabaseService boots and reopens the full 83-migration neutral schema; 083 is applied by the unified sequence',()=>{
 const db=new DatabaseService(':memory:');try{
  assert.equal(MIGRATIONS.length,84);assert.equal(MIGRATION_MANIFEST.length,84);assert.equal(db.health(),true);
  const before=snapshot(db.database);db.migrate();assert.deepEqual(snapshot(db.database),before);present083(db.database);noBusiness(db.database);
  const rows=db.database.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();assert.equal(rows.length,84);assert.doesNotThrow(()=>validateMigrationHistory(rows));
  // Pure metadata-array validation of an historical 083 fingerprint: no SQL.
  assert.doesNotThrow(()=>validateMigrationHistory(MIGRATION_MANIFEST));
 }finally{db.onModuleDestroy();}
});
for(const kind of ['missing','gap','reordered','checksum','unknown','historical-083-drift'])test(`migration history rejects ${kind} without executing 083`,()=>{
 let rows=MIGRATION_MANIFEST.slice(0,82).map(r=>({...r}));
 if(kind==='missing')rows.pop();if(kind==='gap')rows.splice(40,1);if(kind==='reordered')[rows[4],rows[5]]=[rows[5],rows[4]];if(kind==='checksum')rows[3].checksum='0'.repeat(64);if(kind==='unknown')rows[0].id='000_unknown';if(kind==='historical-083-drift')rows=[...rows,{...MIGRATION_MANIFEST[82],checksum:'0'.repeat(64)}];
 assert.throws(()=>validateMigrationHistory(rows));
});
test('staging uses existing immutable chunks; preview/pages have no canonical writes; commit stores an audited receipt',()=>{
 const h=definitionJournalFixture();try{
  const original=snapshot(h.db),next=altered(h),c=h.preview(next),staged=snapshot(h.db);
  for(const name of Object.keys(original).filter(t=>t!=='native_definition_chunks'))assert.deepEqual(staged[name],original[name],name);
  const {confirmed,...pageBase}=c;assert.equal(confirmed,true);
  const page=h.run({...pageBase,protocol:'native-definition-reconcile-review-v1',chunkIndex:0});
  assert.equal(page.authority_activated,false);assert.deepEqual(snapshot(h.db),staged);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
test('real definition commit preserves the original immutable import and stores only new journal/audit plus explicit metadata deltas',()=>{
 const h=definitionJournalFixture();try{
  const imports=h.db.prepare('SELECT * FROM native_definition_imports').all(),next=altered(h),c=h.preview(next),before=snapshot(h.db);
  const result=h.run(c);assert.equal(result.definitions_reconciled,true);assert.equal(result.authority_activated,false);
  assert.equal(h.db.prepare('SELECT name_en FROM companies WHERE id=?').get(next.companies[0].id).name_en,next.companies[0].nameEn);
  assert.equal(currentNativeDefinitionManifest(h.db,workspace).accounts[1].nameEn,next.accounts[1].nameEn);
  assert.equal(definitionJournalState(h.db,workspace).entries.length,1);
  assert.deepEqual(h.db.prepare('SELECT * FROM native_definition_imports').all(),imports);
  const after=snapshot(h.db);for(const t of Object.keys(before).filter(t=>!['companies','accounts','audit_log','idempotency_records','native_definition_chunks'].includes(t)))assert.deepEqual(after[t],before[t],t);
  for(const old of before.native_definition_chunks)assert.deepEqual(after.native_definition_chunks.find(r=>r.transfer_id===old.transfer_id&&r.chunk_index===old.chunk_index),old);
  const count=h.db.prepare('SELECT total_changes() n').get().n;assert.deepEqual(h.run(c),result);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,count);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
test('two successive updates form an audited hash chain and resolve the newest manifest',()=>{
 const h=definitionJournalFixture();try{
  const next=altered(h);h.run(h.preview(next));next.accounts[1].nameEn='Second approved revision';h.run(h.preview(next));
  const state=definitionJournalState(h.db,workspace);assert.equal(state.entries.length,2);assert.notEqual(state.entries[1].previousHash,'');assert.equal(state.manifest.accounts[1].nameEn,next.accounts[1].nameEn);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
test('account-key binding and later name reconciliation use the actual audited overlay without mock staging',()=>{
 const h=definitionJournalFixture();try{
  h.bind();const next=altered(h),result=h.run(h.preview(next));assert.equal(result.definitions_reconciled,true);
  assert.equal(h.db.prepare('SELECT system_key,name_en FROM accounts WHERE id=?').get(next.accounts[1].id).system_key,'inventory_transit');
  assert.equal(currentNativeDefinitionManifest(h.db,workspace).accounts[1].systemKey,null);noBusiness(h.db);present083(h.db);
 }finally{h.close();}
});
for(const kind of ['audit','receipt','second-account-update'])test(`${kind} failure rolls metadata, journal and audit back together`,()=>{
 const h=definitionJournalFixture();try{
  const next=altered(h);next.accounts[0].nameEn='Explicitly revised root';const c=h.preview(next);
  if(kind==='audit')h.db.exec("CREATE TEMP TRIGGER fail_def_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_definition_reconciliation' BEGIN SELECT RAISE(ABORT,'injected audit failure'); END");
  if(kind==='receipt')h.db.exec(`CREATE TEMP TRIGGER fail_def_receipt BEFORE INSERT ON idempotency_records WHEN NEW.scope='${scope}' BEGIN SELECT RAISE(ABORT,'injected receipt failure'); END`);
  if(kind==='second-account-update')h.db.exec(`CREATE TEMP TRIGGER fail_def_update BEFORE UPDATE ON accounts WHEN NEW.id='${next.accounts[1].id}' BEGIN SELECT RAISE(ABORT,'injected update failure'); END`);
  const before=snapshot(h.db);assert.throws(()=>h.run(c));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);present083(h.db);
 }finally{h.close();}
});
for(const kind of ['source','owner','target-hash','command-hash','previous-hash','audit','receipt','missing-audit','removed-tail','foreign-scope'])test(`journal refuses ${kind} corruption without further writes`,()=>{
 const h=definitionJournalFixture();try{
  h.run(h.preview(altered(h)));const row=record(h),e=JSON.parse(row.response_json);
  if(kind==='source')e.sourceJson+=' ';
  if(kind==='owner')e.owner='foreign-owner';if(kind==='target-hash')e.targetHash='0'.repeat(64);if(kind==='command-hash')e.commandHash='0'.repeat(64);if(kind==='previous-hash')e.previousHash='0'.repeat(64);if(kind==='receipt')e.receipt.authority_activated=true;
  if(['source','owner','target-hash','command-hash','previous-hash','receipt'].includes(kind))h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(JSON.stringify(e),scope);
  if(kind==='audit')h.db.prepare("UPDATE audit_log SET metadata_json='{}' WHERE id=?").run(e.operationId);
  if(kind==='missing-audit')h.db.prepare('DELETE FROM audit_log WHERE id=?').run(e.operationId);
  if(kind==='removed-tail')h.db.prepare('DELETE FROM idempotency_records WHERE scope=?').run(scope);
  if(kind==='foreign-scope')h.db.prepare('UPDATE idempotency_records SET scope=? WHERE scope=?').run(scope+'foreign',scope);
  const before=snapshot(h.db);assert.throws(()=>currentNativeDefinitionManifest(h.db,workspace));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);
 }finally{h.close();}
});
for(const kind of ['suspended-owner','stale-target','expired','forged-preview','structural-code','remove-account','currency-withdrawal'])test(`definition reconciliation rejects ${kind} with no canonical effect`,()=>{
 const h=definitionJournalFixture();try{
  const next=altered(h);if(kind==='structural-code')next.accounts[1].code='99999';if(kind==='remove-account')next.accounts.pop();if(kind==='currency-withdrawal')next.accounts[1].currencies=['YER'];
  if(['structural-code','remove-account','currency-withdrawal'].includes(kind)){const base=h.stage(next),before=snapshot(h.db);assert.throws(()=>h.run({...base,protocol:'native-definition-reconcile-preview-v1',challenge:'a'.repeat(64)}));assert.deepEqual(snapshot(h.db),before);}
  else{const c=h.preview(next);if(kind==='suspended-owner')h.db.prepare("UPDATE users SET status='suspended' WHERE id='definition-owner'").run();if(kind==='stale-target')h.db.prepare('UPDATE accounts SET name_en=name_en WHERE id=?').run(next.accounts[1].id);if(kind==='expired')c.preview.expires_at=Date.now()-1;if(kind==='forged-preview')c.preview.proof='0'.repeat(64);const before=snapshot(h.db);assert.throws(()=>h.run(c));assert.deepEqual(snapshot(h.db),before);}
  noBusiness(h.db);present083(h.db);
 }finally{h.close();}
});

test('real file-backed DatabaseService reopens the same 83-migration database, stays idempotent and keeps existing metadata',()=>{
 const dir=mkdtempSync(join(tmpdir(),'native-approved-bootstrap-')),file=join(dir,'metadata.sqlite');let service;
 try{service=new DatabaseService(file);service.database.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('preserved-owner','existing-owner','public-test-only','Existing owner','active')").run();
  const before=snapshot(service.database);service.onModuleDestroy();service=new DatabaseService(file);assert.deepEqual(snapshot(service.database),before);assert.equal(service.health(),true);present083(service.database);noBusiness(service.database);
 }finally{if(service)service.onModuleDestroy();rmSync(dir,{recursive:true,force:true});}
});
test('existing v1 imports can adopt unchanged v2 definitions, new cost centers and one warehouse link on the unified schema',()=>{
 const h=definitionJournalFixture();try{const next=copy(h.manifest);next.protocol='native-definition-manifest-v2';next.costCenters=[{id:'local-definition-company:branch',companyId:next.companies[0].id,code:'BRANCH',nameAr:'فرع محايد',nameEn:'Neutral branch',type:'branch',parentId:null,active:true,createdBy:'definition-owner',source:{}}];next.warehouses[0].costCenterId=next.costCenters[0].id;
  const r=h.run(h.preview(next));assert.equal(r.changed_record_count,2);assert.equal(currentNativeDefinitionManifest(h.db,workspace).protocol,next.protocol);assert.equal(h.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=?').get(next.warehouses[0].id).cost_center_id,next.costCenters[0].id);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
test('a newly reconciled account has audited source provenance and can receive a selected key, unlike an unreviewed manual row',()=>{
 const h=definitionJournalFixture();try{const next=copy(h.manifest),a={...copy(next.accounts[1]),id:'local-definition-company:new-cash',code:'1199',nameAr:'حساب نقد محايد',nameEn:'Neutral cash definition',source:{}};next.accounts.push(a);h.run(h.preview(next));
  const bound=h.bind(a,'cash');assert.equal(bound.keys_bound,true);assert.equal(h.db.prepare('SELECT system_key FROM accounts WHERE id=?').get(a.id).system_key,'cash');assert.equal(currentNativeDefinitionManifest(h.db,workspace).accounts.length,3);present083(h.db);noBusiness(h.db);
 }finally{h.close();}
});
test('generic idempotency rows and wrong-scope payloads cannot impersonate an audited definition journal',()=>{
 const h=definitionJournalFixture();try{h.run(h.preview(altered(h)));const r=record(h);h.db.prepare('DELETE FROM idempotency_records WHERE scope=?').run(scope);h.db.prepare('INSERT INTO idempotency_records VALUES(?,?,?,?,?)').run('unrelated-receipt',r.idempotency_key,r.request_hash,r.response_json,r.created_at);const before=snapshot(h.db);assert.throws(()=>currentNativeDefinitionManifest(h.db,workspace));assert.deepEqual(snapshot(h.db),before);}finally{h.close();}
});
test('restore script shares the exact approved/historical migration-history validator; no restore is executed',()=>{
 const source=readFileSync(new URL('../scripts/restore-sqlite.mjs',import.meta.url),'utf8');assert.ok(source.includes('validateMigrationHistory(migrations)'));assert.ok(!source.includes('migrations.length !== MIGRATION_MANIFEST.length'));
});

test('immutable journal seal survives receipt-and-audit deletion and prevents accepting an older manifest',()=>{
 const h=definitionJournalFixture();try{h.run(h.preview(altered(h)));const r=record(h),entry=JSON.parse(r.response_json);h.db.prepare('DELETE FROM audit_log WHERE id=?').run(entry.operationId);h.db.prepare('DELETE FROM idempotency_records WHERE scope=?').run(scope);const before=snapshot(h.db);assert.throws(()=>currentNativeDefinitionManifest(h.db,workspace));assert.deepEqual(snapshot(h.db),before);assert.throws(()=>h.db.prepare("DELETE FROM native_definition_chunks WHERE transfer_id LIKE 'native-definition-reconcile-receipt-%'").run(),/immutable/);noBusiness(h.db);}finally{h.close();}
});
test('mutable receipt and audit cannot jointly rewrite a sealed source manifest',()=>{
 const h=definitionJournalFixture();try{h.run(h.preview(altered(h)));const r=record(h),entry=JSON.parse(r.response_json);const source=JSON.parse(entry.sourceJson);source.accounts[1].nameEn='Coordinated mutable replacement';entry.sourceJson=JSON.stringify(source);entry.manifestHash=createHash('sha256').update(entry.sourceJson).digest('hex');entry.receipt.manifest_hash=entry.manifestHash;h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(JSON.stringify(entry),scope);h.db.prepare('UPDATE audit_log SET metadata_json=? WHERE id=?').run(JSON.stringify(entry.receipt),entry.operationId);const before=snapshot(h.db);assert.throws(()=>currentNativeDefinitionManifest(h.db,workspace));assert.deepEqual(snapshot(h.db),before);}finally{h.close();}
});
