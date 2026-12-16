// Explicitly authorized schema migration on offline copies only. No business DML.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module');
const {DatabaseSync}=require('node:sqlite');const ts=require('typescript');const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../src');
require.extensions['.ts']=(module,file)=>{assert.ok(file.startsWith(root+path.sep));module._compile(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,experimentalDecorators:true,emitDecoratorMetadata:true}}).outputText,file);};
const {DatabaseService}=require('../src/database.service.ts');
const dir='/home/user/round18-integration',copy=dir+'/migration-copy.sqlite',backup=dir+'/pre068-backup.sqlite';
assert.ok(fs.existsSync(copy)&&fs.existsSync(backup));assert.notEqual(fs.realpathSync(copy),'/home/user/round16/runtime/acceptance.sqlite');
const quote=n=>'"'+n.replaceAll('"','""')+'"';
function snapshot(db,columns){
 const result={};columns??=Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r=>[r.name,db.prepare('PRAGMA table_info('+quote(r.name)+')').all().map(c=>c.name)]));
 for(const [table,cols] of Object.entries(columns)){
  const records=db.prepare('SELECT '+cols.map(quote).join(',')+' FROM '+quote(table)).all().map(row=>JSON.stringify(cols.map(col=>row[col] instanceof Uint8Array?Buffer.from(row[col]).toString('hex'):row[col]))).sort();
  result[table]={rows:records.length,sha256:crypto.createHash('sha256').update(records.join('\n')).digest('hex')};
 }return {columns,tables:result};
}
let db=new DatabaseSync(copy,{readOnly:true});const before=snapshot(db);const migrationsBefore=db.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();db.close();
assert.equal(migrationsBefore.at(-1).id,'066_command_decisions');
const service=new DatabaseService(copy);db=service.database;
const businessColumns=Object.fromEntries(Object.entries(before.columns).filter(([n])=>n!=='schema_migrations'));
assert.deepEqual(snapshot(db,businessColumns).tables,Object.fromEntries(Object.entries(before.tables).filter(([n])=>n!=='schema_migrations')));
const migrationsAfter=db.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();
assert.deepEqual(migrationsAfter.slice(0,migrationsBefore.length),migrationsBefore);
assert.deepEqual(migrationsAfter.slice(migrationsBefore.length).map(r=>r.id),['067_commercial_policy','068_payment_destination_profiles']);
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
assert.equal(db.prepare('SELECT count(*) AS n FROM payment_destination_profiles').get().n,0);
const current=snapshot(db);service.migrate();assert.deepEqual(snapshot(db).tables,current.tables);db.close();
const rollback=dir+'/rollback-copy.sqlite';fs.copyFileSync(backup,rollback);const rollbackService=new DatabaseService(rollback);rollbackService.database.exec('BEGIN IMMEDIATE');
// Transactional DDL rollback rehearsal on the isolated copy; no business data.
rollbackService.database.exec('CREATE TABLE r18_ddl_rollback_probe(id TEXT)');rollbackService.database.exec('ROLLBACK');
assert.equal(rollbackService.database.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='r18_ddl_rollback_probe'").get().n,0);rollbackService.database.close();
const restored=dir+'/restore-verification.sqlite';fs.copyFileSync(backup,restored);const restore=new DatabaseSync(restored,{readOnly:true});assert.deepEqual(snapshot(restore).tables,before.tables);assert.equal(restore.prepare('PRAGMA integrity_check').get().integrity_check,'ok');restore.close();
console.log(JSON.stringify({mode:'isolated_copy_schema_migration_not_functional_acceptance',source_database_opened_by_test:false,copy_from_version:'066',applied_required_versions:['067','068'],original_columns_and_data_preserved:true,prior_migration_checksums_preserved:true,idempotent:true,integrity_check:'ok',foreign_key_check:0,ddl_rollback_verified:true,pre_migration_backup_restore_verified:true,new_payment_profiles:0,new_business_documents:0,passed:true},null,2));
