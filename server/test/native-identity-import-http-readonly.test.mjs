import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import security from '../dist/http/native-host-security.js';
import verifier from '../dist/auth/password-verifier.js';
import { MIGRATIONS } from '../dist/database.service.js';

const credential='{"salt":"AAECAwQFBgcICQoLDA0ODw==","hash":"HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs="}';
const password='public-interop-vector-only-π';
const digest=value=>createHash('sha256').update(value).digest('hex');
const workspace=digest('original-owner\0original-device');
const source={protocol:'native-identity-import-v1',workspaceId:workspace,ownerId:'original-owner',deviceId:'original-device',users:[
 {id:'original-owner',loginIdentifier:'original-owner',loginPhone:null,contactEmail:'same@example.invalid',contactPhone:'+967700000001',displayName:'المالك الحالي',isActive:true,mustChangePassword:false,isWorkspaceOwner:true,credential,
  scopes:[{companyId:'original-company',roles:['owner'],permissions:['companies:manage','users:manage']}]},
 {id:'original-staff',loginIdentifier:'original-staff',loginPhone:null,contactEmail:'same@example.invalid',contactPhone:'+967700000001',displayName:'Existing staff',isActive:false,mustChangePassword:false,isWorkspaceOwner:false,credential,
  scopes:[{companyId:'original-company',roles:['assistant'],permissions:['catalog:read']}]},
]};
const command=(manifest=source)=>{const manifestJson=JSON.stringify(manifest),requestHash=digest(manifestJson);return {protocol:'native-identity-import-v1',manifestJson,requestHash,operationId:'native-identity-'+requestHash,confirmed:true};};
function seal(body,secret,options={}) {
 const key=createHmac('sha256',Buffer.from(secret,'hex')).update('alaber-native-identity-aead-v1').digest();
 const iv=options.iv??randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(workspace));
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(body)),cipher.final()]);
 const sealedJson=JSON.stringify({iv:iv.toString('base64'),ciphertext:encrypted.toString('base64'),tag:cipher.getAuthTag().toString('base64')});
 return {protocol:'native-identity-sealed-v1',sealedJson,proof:createHmac('sha256',Buffer.from(secret,'hex')).update('request\0'+workspace+'\0'+sealedJson).digest('hex')};
}
function open(wire,secret) {
 assert.equal(wire.protocol,'native-identity-sealed-ack-v1');
 assert.equal(wire.proof,createHmac('sha256',Buffer.from(secret,'hex')).update('response\0'+workspace+'\0'+wire.receiptJson).digest('hex'));
 return JSON.parse(wire.receiptJson);
}

// Identity metadata ONLY. No cart/order/invoice/voucher/journal/stock writes.
test('encrypted private native import commits exact existing identities once, rolls back atomically and never releases quarantine',async()=>{
 const secret=randomBytes(32).toString('hex');
 const env={SQLITE_DATABASE_PATH:':memory:',AUTH_JWT_SECRET:randomBytes(48).toString('hex'),NODE_ENV:'test',
  EMBEDDED_HOST:'true',HOST:'127.0.0.1',REQUIRE_PAIRED_DEVICES:'true',HOST_LAUNCH_PROOF:digest(secret),HOST_PRIVATE_LAUNCH_SECRET:secret,HOST_WORKSPACE_ID:workspace};
 const beforeEnv=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 let app;
 try {
  app=await NestFactory.create(AppModule,new FastifyAdapter({bodyLimit:1024*1024}),{logger:false,abortOnError:false});
  const db=app.get(DatabaseService).database;security.installNativeHostQuarantine(app.getHttpAdapter().getInstance(),db);
  app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');const root=await app.getUrl();
  const send=async(wire,headers={})=>{
   const response=await fetch(root+'/v1/native/identity/import',{method:'POST',headers:{'content-type':'application/json','x-alaber-private-import':'sealed-v1',...headers},body:JSON.stringify(wire),signal:AbortSignal.timeout(15000)});
   return {status:response.status,body:await response.json()};
  };
  const initial={users:db.prepare('SELECT * FROM users ORDER BY id').all(),migrations:db.prepare('SELECT * FROM schema_migrations ORDER BY rowid').all(),roles:db.prepare('SELECT * FROM user_company_roles').all(),global:db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='user_roles'").all(),access:db.prepare('SELECT * FROM user_company_access').all()};
  assert.equal(initial.migrations.length,MIGRATIONS.length);assert.equal(MIGRATIONS.at(-1).id,'084_return_refund_link');
  const health=await(await fetch(root+'/v1/health')).json();assert.equal(health.nativeHost.authorityReady,false);assert.equal(health.nativeHost.launchProof,digest(secret));
  const raw=command();assert.equal((await send(raw)).status,423,'plaintext import is never accepted');
  assert.equal((await send(seal(raw,digest(secret)))).status,423,'public launchProof is NOT the launch secret');
  assert.equal((await send(seal(raw,secret),{origin:'https://untrusted.invalid'})).status,423);
  assert.equal((await send(seal(raw,secret),{'sec-fetch-site':'same-origin'})).status,423);
  assert.equal((await send(seal(raw,secret),{'x-alaber-private-import':'wrong'})).status,423);
  assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY id').all(),initial.users);
  db.exec(`CREATE TRIGGER abort_identity_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_import'
    BEGIN SELECT RAISE(ABORT,'identity-metadata-rollback-probe'); END;`);
  const failed=await send(seal(raw,secret));assert.equal(failed.status,409);
  assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY id').all(),initial.users);
  for(const table of ['account_contacts','native_identity_imports'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
  assert.equal(JSON.stringify(failed.body).includes('rollback-probe'),false);
  db.exec('DROP TRIGGER abort_identity_audit');
  const success=await send(seal(raw,secret));assert.equal(success.status,200);const receipt=open(success.body,secret);
  assert.equal(receipt.identity_imported,true);assert.equal(receipt.imported_users,2);assert.equal(receipt.imported_scope_snapshots,2);
  assert.equal(receipt.owner_user_id,'original-owner');assert.equal(receipt.request_hash,raw.requestHash);
  for(const flag of ['grants_permissions','business_data_imported','authority_activated','phone_ownership_verified'])assert.equal(receipt[flag],false);
  assert.deepEqual(db.prepare("SELECT id,email,status FROM users WHERE id LIKE 'original-%' ORDER BY id").all().map(r=>({...r})),[
    {id:'original-owner',email:'original-owner',status:'active'},{id:'original-staff',email:'original-staff',status:'suspended'}]);
  const hash=db.prepare("SELECT password_hash FROM users WHERE id='original-owner'").get().password_hash;
  assert.equal(hash,verifier.encodeLocalCredentialVerifier(credential));assert.equal(await verifier.verifyStoredPassword(password,hash),true);
  assert.equal(db.prepare('SELECT count(*) n FROM account_contacts WHERE phone=?').get('+967700000001').n,2,'shared contact retained without merging accounts');
  assert.equal(db.prepare('SELECT count(*) n FROM users WHERE phone IS NOT NULL').get().n,0,'contact phone is not promoted to login alias');
  const scopes=JSON.parse(db.prepare('SELECT source_scopes_json FROM native_identity_imports').get().source_scopes_json);
  assert.equal(scopes.find(s=>s.id==='original-staff').scopes[0].permissions.join(','),'catalog:read');
  assert.equal(JSON.stringify(scopes).includes('credential'),false);
  const after=db.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual(open((await send(seal(raw,secret))).body,secret),receipt,'lost-ack replay returns original receipt');
  assert.equal(db.prepare('SELECT total_changes() n').get().n,after,'exact replay makes no additional write');
  const changed=structuredClone(source);changed.users[0].displayName='Changed source';
  assert.equal((await send(seal(command(changed),secret))).status,409,'cannot overwrite a previously imported workspace');
  const wrong={...command(),requestHash:'a'.repeat(64)};assert.equal((await send(seal(wrong,secret))).status,400);
  const duplicate=structuredClone(source);duplicate.users[1].loginIdentifier='ORIGINAL-OWNER';
  assert.equal((await send(seal(command(duplicate),secret))).status,400);
  assert.deepEqual(db.prepare('SELECT * FROM user_company_roles').all(),initial.roles);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='user_roles'").all(),initial.global);
  assert.deepEqual(db.prepare('SELECT * FROM user_company_access').all(),initial.access);
  for(const path of ['/v1/auth/login','/v1/guest/sessions','/v1/sync/push']){
   const response=await fetch(root+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({identifier:'original-owner',password})});assert.equal(response.status,423);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM refresh_sessions').get().n,0);
  assert.throws(()=>db.exec("UPDATE native_identity_imports SET request_hash='changed'"),/immutable/);
  assert.throws(()=>db.exec('DELETE FROM native_identity_imports'),/immutable/);
  for(const table of ['orders','sales_invoices','journal_entries','guest_cart_items','guest_account_links'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
  assert.deepEqual(db.prepare('SELECT * FROM schema_migrations ORDER BY rowid').all(),initial.migrations);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 } finally {
  if(app)await app.close();for(const [k,v]of Object.entries(beforeEnv)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
 }
});
