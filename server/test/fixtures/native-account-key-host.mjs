// Definition/security metadata only, real approved bootstrap through <=082.
// Optional full AppModule proves the quarantine path, NOT business acceptance.
// No business transactions, production workspaces, builds or migration 083.
import 'reflect-metadata';
import { createHash,randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import Fastify from 'fastify';
import { DatabaseService, validateMigrationHistory } from '../../dist/database.service.js';
import { nativeTaxHistory } from '../../dist/accounting/native-company-tax-consumer.js';
import { nativePolicyMappings } from '../../dist/accounting/native-company-policy-journal.js';
import { AppModule } from '../../dist/app.module.js';
import security from '../../dist/http/native-host-security.js';
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
let server,service,db,app;
const emit=value=>process.stdout.write(JSON.stringify(value)+'\n');
try {
 for await(const line of lines){
  const command=JSON.parse(line);
  if(!server){
   if(!/^[a-f0-9]{64}$/.test(command.secret)||!/^[a-f0-9]{64}$/.test(command.workspaceId))throw new Error('invalid test bootstrap');
   const proof=createHash('sha256').update(command.secret).digest('hex');
   Object.assign(process.env,{SQLITE_DATABASE_PATH:':memory:',NODE_ENV:'test',AUTH_JWT_SECRET:randomBytes(48).toString('hex'),EMBEDDED_HOST:'true',HOST:'127.0.0.1',REQUIRE_PAIRED_DEVICES:'true',HOST_LAUNCH_PROOF:proof,HOST_PRIVATE_LAUNCH_SECRET:command.secret,HOST_WORKSPACE_ID:command.workspaceId});
   if(command.fullApp===true){
    app=await NestFactory.create(AppModule,new FastifyAdapter({bodyLimit:1024*1024}),{logger:false,abortOnError:false});
    service=app.get(DatabaseService);db=service.database;server=app.getHttpAdapter().getInstance();security.installNativeHostQuarantine(server,db);app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');
   }else{
    service=new DatabaseService(':memory:');db=service.database;server=Fastify({bodyLimit:1024*1024});security.installNativeHostQuarantine(server,db);
    server.get('/v1/health',async()=>({status:'ok',nativeHost:{authorityReady:false,launchProof:proof}}));await server.listen({host:'127.0.0.1',port:0});
   }
   const history=db.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();
   validateMigrationHistory(history);
   if(!history.some(({id})=>id==='083_native_definition_reconciliation')||!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='native_definition_reconciliations'").get())throw new Error('unified native bootstrap missing definition schema');
   const root=app?await app.getUrl():`http://127.0.0.1:${server.server.address().port}`;
   emit({root,schema:history.length,fullApp:command.fullApp===true,deferred:[]});
  }else if(command.action==='inspect'){
   const count=t=>db.prepare(`SELECT count(*) n FROM ${t}`).get().n;
   emit({settings_receipts:db.prepare("SELECT count(*) n FROM idempotency_records WHERE scope LIKE 'native-company-settings-v1:%'").get().n,settings_audits:db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_company_settings_reconciled'").get().n,profiles:db.prepare('SELECT id,name_ar,name_en,address_line,city,country_code,logo_url FROM companies ORDER BY id').all(),tax_settings:db.prepare('SELECT * FROM tax_settings ORDER BY company_id').all().map(row=>{nativeTaxHistory(db,row.company_id);return row;}),tax_rules:db.prepare('SELECT * FROM tax_rules ORDER BY id').all(),tax_versions:db.prepare('SELECT * FROM tax_settings_versions ORDER BY id').all(),policy_receipts:db.prepare("SELECT count(*) n FROM idempotency_records WHERE scope LIKE 'native-company-policy-v1:%'").get().n,policy_audits:db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_company_policy_reconciliation'").get().n,policies:db.prepare('SELECT * FROM company_accounting_policies ORDER BY company_id').all().map(row=>({...row,...nativePolicyMappings(db,row.company_id,row)})),schema:count('schema_migrations'),has_083:!!db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get(),keys:db.prepare('SELECT id,company_id,system_key FROM accounts WHERE id LIKE ? ORDER BY id').all(command.prefix+'%'),receipts:db.prepare("SELECT count(*) n FROM idempotency_records WHERE scope LIKE 'native-account-keys-v1:%'").get().n,audits:db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_account_keys_bound'").get().n,definition_receipts:db.prepare("SELECT count(*) n FROM idempotency_records WHERE scope LIKE 'native-definition-reconcile-journal-v1:%'").get().n,definition_audits:db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_definition_reconciliation'").get().n,companies:db.prepare('SELECT id,name_en FROM companies ORDER BY id').all(),accounts:db.prepare('SELECT id,name_en FROM accounts ORDER BY id').all(),deferred:[],business:Object.fromEntries(['orders','sales_invoices','journal_entries','journal_lines','payment_receipts','inventory_movements'].map(t=>[t,count(t)])),foreign_keys:db.prepare('PRAGMA foreign_key_check').all()});
  }else if(command.action==='suspend-owner'){
   db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(command.ownerId);emit({owner_suspended:true});
  }else if(command.action==='fail-audit'||command.action==='fail-definition-audit'||command.action==='fail-policy-audit'||command.action==='fail-settings-audit'){
   const action=command.action==='fail-audit'?'identity.native_account_keys_bound':command.action==='fail-definition-audit'?'identity.native_definition_reconciliation':command.action==='fail-policy-audit'?'identity.native_company_policy_reconciliation':'identity.native_company_settings_reconciled';
   db.exec(`CREATE TEMP TRIGGER fail_metadata_audit BEFORE INSERT ON audit_log WHEN NEW.action='${action}' BEGIN SELECT RAISE(ABORT,'metadata audit injection');END`);emit({audit_failure_enabled:true});
  }else if(command.action==='stop')break;
  else throw new Error('metadata-only action rejected');
 }
} finally {lines.close();if(app)await app.close();else{if(server)await server.close();if(service)service.onModuleDestroy();}}
