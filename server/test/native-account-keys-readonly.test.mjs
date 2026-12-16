import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash,createHmac,randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseService, MIGRATIONS } from '../dist/database.service.js';
import { importNativeIdentity } from '../dist/auth/native-identity-import.js';
import { importNativeDefinitions } from '../dist/auth/native-definition-import.js';
import { bindNativeAccountKeys } from '../dist/accounting/native-account-keys.js';
import { nativeAccountDefinitionKey } from '../dist/accounting/native-account-key-definition.js';
import { deferredInventoryAccounts } from '../dist/accounting/deferred-inventory-accounts.js';
import { nativeDefinitionReconcileState } from '../dist/auth/native-definition-reconcile-state.js';
import definitionStore from '../dist/auth/native-definition-reconcile-storage.js';
import { accountKeyContracts,approvedAccountKey,reviewKeyTarget } from '../dist/accounting/native-account-key-review.js';
import { identityCommand,definitionManifest,transfer,workspace } from './fixtures/native-definition-http.mjs';

// Definition/security metadata ONLY. No AppModule/DatabaseService instance,
// no migration 083, no business API, no orders/payments/journals generated.
const scope='native-account-keys-v1:'+workspace;
const tables=['schema_migrations','users','account_contacts','refresh_sessions','companies','accounts','account_currency_support','warehouses','roles','role_permissions','user_company_access','user_company_roles','native_identity_imports','native_definition_imports','native_definition_chunks','audit_log','idempotency_records'];
const snapshot=h=>Object.fromEntries(tables.map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));
function fixture({large=false,wide=false,originalAssetKey=false,transit=false}={}){
 const db=new DatabaseSync(':memory:');
 try{
  db.exec("PRAGMA foreign_keys=ON;CREATE TABLE schema_migrations(id TEXT PRIMARY KEY,checksum TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT 'metadata-only')");
  const previous=MIGRATIONS.filter(m=>m.id<'083_native_definition_reconciliation');assert.equal(previous.length,82);
  for(const m of previous){db.exec(m.sql);db.prepare('INSERT INTO schema_migrations(id,checksum) VALUES(?,?)').run(m.id,createHash('sha256').update(m.sql).digest('hex'));}
  const identity=identityCommand();importNativeIdentity(db,identity,workspace);
  const manifest=definitionManifest();if(originalAssetKey)manifest.accounts[0].systemKey='assets';
  if(transit)manifest.accounts.push({...manifest.accounts[1],id:'neutral-transit-account',code:'1320',systemKey:'inventory_transit',source:{neutral:true}});
  if(large)for(let i=0;i<1500;i++)manifest.accounts.push({...manifest.accounts[1],id:'neutral-key-account-'+i,code:String(10000+i),nameAr:'حساب محايد '+i,nameEn:'Neutral account '+i});
  if(wide)Object.entries(accountKeyContracts).forEach(([key,contract],i)=>manifest.accounts.push({...manifest.accounts[1],id:'neutral-contract-'+i,code:String(20000+i),nameAr:'ح'.repeat(120),nameEn:'N'.repeat(180),type:contract[0],normalBalance:contract[1],posting:Boolean(contract[2]),parentId:null,source:{reviewKey:key}}));
  const t=transfer(manifest);for(const c of t.chunks)importNativeDefinitions(db,c,workspace);importNativeDefinitions(db,t.commit,workspace);
  const h={db,identity,manifest,secret:randomBytes(32).toString('hex')};
  h.run=c=>bindNativeAccountKeys(db,c,workspace,h.secret);h.close=()=>db.close();return h;
 }catch(e){db.close();throw e;}
}
function binding(a,key){return {companyId:a.companyId,accountId:a.id,key,expected:{code:a.code,nameAr:a.nameAr,nameEn:a.nameEn,type:a.type,normalBalance:a.normalBalance,posting:a.posting,active:a.active,parentId:a.parentId,currencyMode:a.currencyMode,currencies:[...a.currencies].sort(),sourceKey:a.systemKey}};}
function command(h,{two=false}={}){return {protocol:'native-account-keys-review1-v1',workspaceId:workspace,ownerId:'definition-owner',identity:h.identity,identityRequestHash:h.identity.requestHash,bindings:[...(two?[binding(h.manifest.accounts[0],'assets')]:[]),binding(h.manifest.accounts[1],'inventory_transit')],challenge:randomBytes(32).toString('hex')};}
function review2(h,c){return {...c,protocol:'native-account-keys-review2-v1',review1:h.run(c)};}
function approval1(h,c){const r=review2(h,c);return {...r,protocol:'native-account-keys-approval1-v1',review2:h.run(r),approved:true};}
function approval2(h,c){const a=approval1(h,c);return {...a,protocol:'native-account-keys-approval2-v1',approval1:h.run(a)};}
const rejectsWithoutWrite=(h,c)=>{const before=snapshot(h);assert.throws(()=>h.run(c));assert.deepEqual(snapshot(h),before);};

test('<=082 schema is sufficient; two mechanical checks and first approval are read-only; only second message binds selected null keys atomically',()=>{
 const h=fixture();try{
  const before=snapshot(h),a=approval1(h,command(h,{two:true}));assert.deepEqual(snapshot(h),before);
  assert.equal(a.review1.reviewer,'source-and-account-contract-v1');assert.equal(a.review2.reviewer,'canonical-target-and-unique-key-v1');
  assert.notEqual(a.review1.proof,a.review2.proof);assert.equal(a.review2.changed_count,2);
  assert.deepEqual(a.review2.deltas.map(x=>[x.before,x.after]),[[null,'assets'],[null,'inventory_transit']]);
  const first=h.run(a);assert.equal(first.canonical_committed,false);assert.deepEqual(snapshot(h),before);
  const result=h.run({...a,protocol:'native-account-keys-approval2-v1',approval1:first});assert.equal(result.keys_bound,true);
  assert.equal(result.grants_permissions,false);assert.equal(result.business_data_imported,false);assert.equal(result.authority_activated,false);
  // This fixture builds a synthetic 82-migration schema on purpose: the subject here is
  // account-key binding, and it must work without the 083 tables. The unified boot
  // sequence itself is covered by migration-policy.test.mjs.
  assert.equal(h.db.prepare('SELECT count(*) n FROM schema_migrations').get().n,82);
  assert.equal(h.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get(),undefined);
  const after=snapshot(h);
  for(const t of tables.filter(t=>!['accounts','audit_log','idempotency_records'].includes(t)))assert.deepEqual(after[t],before[t]);
  for(const row of before.accounts){const next=after.accounts.find(a=>a.id===row.id),b=result.bindings.find(b=>b.accountId===row.id);assert.deepEqual({...next},{...row,system_key:b?b.key:row.system_key});}
  assert.equal(h.db.prepare('SELECT count(*) n FROM idempotency_records WHERE scope=?').get(scope).n,1);
  assert.equal(h.db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_account_keys_bound'").get().n,1);
  assert.equal(approvedAccountKey(h.db,workspace,h.manifest.accounts[1].companyId,h.manifest.accounts[1].id),'inventory_transit');
  for(const t of ['orders','sales_invoices','journal_entries'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{h.close();}
});

test('old second-approval receipt is rejected and cannot rewrite a later administrative change',()=>{
 const h=fixture();try{
  const c=approval2(h,command(h));h.run(c);rejectsWithoutWrite(h,c);
  h.db.prepare('UPDATE accounts SET system_key=NULL WHERE id=?').run(h.manifest.accounts[1].id);rejectsWithoutWrite(h,c);
 }finally{h.close();}
});

for(const kind of ['missing-review1','missing-review2','missing-approval1','not-approved','wrong-review1-proof','wrong-review2-proof','wrong-approval1-proof','changed-challenge','stale-target','stale-owner','expired','unknown-field','wrong-workspace','wrong-owner','empty-selection','duplicate-account','duplicate-key','unknown-key','wrong-type','foreign-id','wrong-currency','changed-source-credential','wrong-protocol-type']){
 test(`account-key guard ${kind} rejects without canonical effects`,()=>{
  const h=fixture();try{
   let c=approval2(h,command(h));
   if(kind==='missing-review1')delete c.review1;
   if(kind==='missing-review2')delete c.review2;
   if(kind==='missing-approval1')delete c.approval1;
   if(kind==='not-approved')c.approved=false;
   if(kind==='wrong-review1-proof')c.review1.proof='a'.repeat(64);
   if(kind==='wrong-review2-proof')c.review2.proof='b'.repeat(64);
   if(kind==='wrong-approval1-proof')c.approval1.proof='c'.repeat(64);
   if(kind==='changed-challenge')c.challenge='d'.repeat(64);
   if(kind==='stale-target')h.db.prepare('UPDATE accounts SET name_en=name_en WHERE id=?').run(c.bindings[0].accountId);
   if(kind==='stale-owner')h.db.prepare("UPDATE users SET status='suspended' WHERE id='definition-owner'").run();
   if(kind==='expired')c.review1.expires_at=Date.now()-1;
   if(kind==='unknown-field')c.skipAudit=true;
   if(kind==='wrong-workspace')c.workspaceId='e'.repeat(64);
   if(kind==='wrong-owner')c.ownerId='unknown-owner';
   if(kind==='empty-selection')c.bindings=[];
   if(kind==='duplicate-account')c.bindings.push({...c.bindings[0],key:'tax:input'});
   if(kind==='duplicate-key')c.bindings.push({...c.bindings[0]});
   if(kind==='unknown-key')c.bindings[0].key='inventory_main';
   if(kind==='wrong-type')c.bindings[0].expected.type='expense';
   if(kind==='foreign-id')c.bindings[0].accountId='company-1:1100';
   if(kind==='wrong-currency')c.bindings[0].expected.currencies=['SAR'];
   if(kind==='changed-source-credential'){const manifest=JSON.parse(c.identity.manifestJson);manifest.users[0].credential=manifest.users[0].credential.replace('HCj0','ACj0');c.identity={...c.identity,manifestJson:JSON.stringify(manifest)};c.identity.requestHash=createHash('sha256').update(c.identity.manifestJson).digest('hex');c.identity.operationId='native-identity-'+c.identity.requestHash;c.identityRequestHash=c.identity.requestHash;}
   if(kind==='wrong-protocol-type')c.protocol=123;
   rejectsWithoutWrite(h,c);
  }finally{h.close();}
 });
}

test('source duplicate-account check rejects a fresh two-key plan before any proof is issued',()=>{
 const h=fixture();try{const c=command(h);c.bindings.push({...c.bindings[0],key:'tax:input'});rejectsWithoutWrite(h,c);}finally{h.close();}
});

test('audit failure is reached after both metadata writes and rolls accounts and receipt back together; stale approvals cannot be reused',()=>{
 const h=fixture();try{
  let attempts=0,updates=0;h.db.function('key_audit_attempt',()=>{attempts++;return 1;});h.db.function('key_update_attempt',()=>{updates++;return 1;});
  h.db.exec("CREATE TRIGGER count_key_updates BEFORE UPDATE OF system_key ON accounts BEGIN SELECT key_update_attempt();END;CREATE TRIGGER fail_key_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_account_keys_bound' BEGIN SELECT key_audit_attempt();SELECT RAISE(ABORT,'metadata-only-audit-failure');END;");
  const c=approval2(h,command(h,{two:true}));rejectsWithoutWrite(h,c);assert.equal(attempts,1);assert.equal(updates,2);
  h.db.exec('DROP TRIGGER fail_key_audit');rejectsWithoutWrite(h,c);
  const fresh=approval2(h,command(h,{two:true}));assert.equal(h.run(fresh).keys_bound,true);
 }finally{h.close();}
});

test('foreign existing canonical key is never overwritten and a foreign account holding requested key is never displaced',()=>{
 const h=fixture();try{
  const a=h.manifest.accounts[1];h.db.prepare("UPDATE accounts SET system_key='cash' WHERE id=?").run(a.id);
  rejectsWithoutWrite(h,approval1WithoutTarget(h,command(h)));
  h.db.prepare('UPDATE accounts SET system_key=NULL WHERE id=?').run(a.id);
  h.db.prepare("INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,is_posting,system_key) VALUES(?,?,'9990','حساب محايد','Neutral account','asset','debit',1,'inventory_transit')").run('foreign-key-holder',a.companyId);
  rejectsWithoutWrite(h,approval1WithoutTarget(h,command(h)));
 }finally{h.close();}
});
function approval1WithoutTarget(h,c){return review2(h,c);}

test('1502 neutral chart accounts and their separate currency definitions are preserved without expanding response limits',()=>{
 const h=fixture({large:true});try{
  assert.equal(h.manifest.accounts.length,1502);const before=snapshot(h),r=h.run(approval2(h,command(h)));
  assert.equal(r.keys_bound,true);assert.equal(h.db.prepare('SELECT count(*) n FROM accounts WHERE company_id=?').get(h.manifest.companies[0].id).n,1502);
  assert.deepEqual(snapshot(h).account_currency_support,before.account_currency_support);
  // Native request/reply limits are unchanged. This proposal's paging is
  // isolated and does not imply owner UI integration or human acceptance.
  assert.ok(Buffer.byteLength(JSON.stringify(r))<=8192);
 }finally{h.close();}
});

test('all contract types pass source checks; oversized 8 KiB review rejects without writes instead of widening transport',()=>{
 const h=fixture({wide:true});try{
  const c=command(h);c.bindings=h.manifest.accounts.slice(2).map(a=>binding(a,a.source.reviewKey)).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  const target=reviewKeyTarget(h.db,c);assert.equal(target.changed,Object.keys(accountKeyContracts).length);
  const rawDeltas=target.rows.map(r=>({company_id:r.binding.companyId,account_id:r.binding.accountId,code:r.row.code,name_ar:r.row.name_ar,name_en:r.row.name_en,key:r.binding.key,before:r.row.system_key,after:r.binding.key}));
  assert.ok(Buffer.byteLength(JSON.stringify(rawDeltas))>8192);
  const first=review2(h,c);assert.equal(first.review1.protocol,'native-account-keys-review1-v1');
  const summary=h.run(first);assert.ok(Buffer.byteLength(JSON.stringify(summary))<=8192);
  // Oversized unpaged contents cannot be substituted for the signed summary.
  rejectsWithoutWrite(h,{...first,protocol:'native-account-keys-approval1-v1',review2:{...summary,deltas:rawDeltas},approved:true});
 }finally{h.close();}
});

test('oversized 1 MiB request cannot bypass current bound',()=>{
 const h=fixture();try{const c=command(h);c.identity={...c.identity,manifestJson:c.identity.manifestJson+' '.repeat(1024*1024)};rejectsWithoutWrite(h,c);}finally{h.close();}
});

test('account keys use only the existing sealed route; migration 083 is neither needed nor instantiated by this suite',()=>{
 const route=readFileSync(new URL('../src/http/native-identity-route.ts',import.meta.url),'utf8');
 assert.ok(route.includes('bindNativeAccountKeys(db,body,policy.workspaceId,policy.secret)'));assert.ok(route.includes('openNativeIdentity(request.body,policy)'));
 assert.equal((route.match(/server.post\(/g)||[]).length,1);assert.ok(!route.includes("'native-account-keys-approval1-v1'"));
 assert.equal(typeof DatabaseService,'function');
});

function wideCommand(h){const c=command(h);c.bindings=h.manifest.accounts.slice(2).map(a=>binding(a,a.source.reviewKey)).sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);return c;}
function paged(h){const c=wideCommand(h),first=review2(h,c),summary=h.run(first);return {first,summary,request:{...first,protocol:'native-account-keys-review-page-v1',review2:summary,chunkIndex:0},approve:{...first,protocol:'native-account-keys-approval1-v1',review2:summary,approved:true}};}
function readPages(h,p){const chunks=[];for(let i=0;i<p.summary.review_chunks;i++){const page=h.run({...p.request,chunkIndex:i});const {proof,...signed}=page;assert.equal(proof,createHmac('sha256',Buffer.from(h.secret,'hex')).update('native-account-keys-v1\0'+JSON.stringify(signed)).digest('hex'));assert.ok(Buffer.byteLength(JSON.stringify(page))<=8192);assert.equal(page.chunk_index,i);const b=Buffer.from(page.chunk_base64,'base64');assert.ok(b.length<=4096);assert.equal(createHash('sha256').update(b).digest('hex'),page.chunk_hash);chunks.push(b);}const bytes=Buffer.concat(chunks);assert.equal(bytes.length,p.summary.review_bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),p.summary.review_hash);return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}

for(const echo of [null,'assets'])test(`AK-SELF-01 manual key cannot gain approval provenance via mixed plan with client echo ${echo}`,()=>{
 const h=fixture();try{const a=h.manifest.accounts[0];h.db.prepare("UPDATE accounts SET system_key='assets' WHERE id=?").run(a.id);const c=command(h,{two:true});c.bindings[0].expected.sourceKey=echo;const r=echo===null?review2(h,c):c;rejectsWithoutWrite(h,r);assert.equal(approvedAccountKey(h.db,workspace,a.companyId,a.id),null);}finally{h.close();}
});

test('original immutable key can be reviewed but is not claimed as a newly approved binding',()=>{
 const h=fixture({originalAssetKey:true});try{const result=h.run(approval2(h,command(h,{two:true})));assert.equal(result.changed_count,1);assert.equal(result.bindings.length,1);assert.equal(result.bindings[0].key,'inventory_transit');assert.equal(result.provenance_contract,'changed-rows-only-v1');assert.equal(approvedAccountKey(h.db,workspace,h.manifest.accounts[0].companyId,h.manifest.accounts[0].id),null);}finally{h.close();}
});

test('legitimate prior receipt proves an existing key without claiming it again in a later mixed operation',()=>{
 const h=fixture();try{const first=h.run(approval2(h,command(h)));const c=command(h,{two:true});c.bindings[1].expected.sourceKey='inventory_transit';const second=h.run(approval2(h,c));assert.equal(first.bindings.length,1);assert.equal(second.changed_count,1);assert.equal(second.bindings.length,1);assert.equal(second.bindings[0].key,'assets');assert.equal(approvedAccountKey(h.db,workspace,h.manifest.accounts[1].companyId,h.manifest.accounts[1].id),'inventory_transit');}finally{h.close();}
});

for(const corrupt of ['legacy-marker','row-count','audit-mismatch','authority-flag','grants-flag','business-flag','wrong-scope','wrong-owner','different-operation'])test(`receipt provenance refuses ${corrupt} without extending trust`,()=>{
 const h=fixture();try{
  h.run(approval2(h,command(h)));const row=h.db.prepare('SELECT * FROM idempotency_records WHERE scope=?').get(scope),r=JSON.parse(row.response_json);
  if(corrupt==='legacy-marker')delete r.provenance_contract;if(corrupt==='row-count')r.changed_count=2;if(corrupt==='authority-flag')r.authority_activated=true;if(corrupt==='grants-flag')r.grants_permissions=true;if(corrupt==='business-flag')r.business_data_imported=true;if(corrupt==='wrong-owner')r.owner_user_id='not-original-owner';if(corrupt==='different-operation')r.binding_hash='a'.repeat(64);
  const json=JSON.stringify(r);h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(json,scope);
  if(corrupt!=='audit-mismatch')h.db.prepare('UPDATE audit_log SET metadata_json=? WHERE id=?').run(json,row.idempotency_key);else h.db.prepare("UPDATE audit_log SET metadata_json='{}' WHERE id=?").run(row.idempotency_key);
  if(corrupt==='wrong-owner'){h.db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) SELECT 'not-original-owner','unrelated@example.invalid',password_hash,'Unrelated principal','active' FROM users WHERE id='definition-owner'").run();h.db.prepare('UPDATE audit_log SET actor_user_id=? WHERE id=?').run(r.owner_user_id,row.idempotency_key);}
  if(corrupt==='different-operation')h.db.prepare('UPDATE idempotency_records SET request_hash=? WHERE scope=?').run(r.binding_hash,scope);
  if(corrupt==='wrong-scope')h.db.prepare('UPDATE idempotency_records SET scope=? WHERE scope=?').run(scope+'-foreign',scope);
  const c=command(h,{two:true});c.bindings[1].expected.sourceKey='inventory_transit';rejectsWithoutWrite(h,c);
 }finally{h.close();}
});

test('paged review preserves Arabic UTF-8 and original bytes; every page is bounded, read-only and required before both approvals',()=>{
 const h=fixture({wide:true});try{
  const before=snapshot(h),p=paged(h);assert.ok(p.summary.review_chunks>1);assert.ok(p.summary.review_bytes>8192);rejectsWithoutWrite(h,p.approve);
  const deltas=readPages(h,p);assert.equal(deltas.length,Object.keys(accountKeyContracts).length);assert.ok(deltas.some(d=>d.name_ar==='ح'.repeat(120)));assert.deepEqual(snapshot(h),before);
  const first=h.run(p.approve);assert.equal(first.canonical_committed,false);assert.deepEqual(snapshot(h),before);
  const receipt=h.run({...p.approve,protocol:'native-account-keys-approval2-v1',approval1:first});assert.equal(receipt.changed_count,deltas.length);assert.equal(receipt.bindings.length,deltas.length);assert.ok(Buffer.byteLength(JSON.stringify(receipt))<=8192);
  rejectsWithoutWrite(h,{...p.request,chunkIndex:0});
  for(const t of ['orders','sales_invoices','journal_entries','payment_receipts','inventory_movements'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
 }finally{h.close();}
});

for(const kind of ['skip-first','negative','fractional','past-last','missing-index','wrong-index-type','summary-proof','summary-hash','challenge','stale-write','partial-approval','new-preview','missing-summary','unexpected-field'])test(`paged account review rejects ${kind} with no database writes`,()=>{
 const h=fixture({wide:true});try{
  const p=paged(h);let c={...p.request};
  if(kind==='skip-first')c.chunkIndex=1;if(kind==='negative')c.chunkIndex=-1;if(kind==='fractional')c.chunkIndex=0.5;if(kind==='past-last')c.chunkIndex=p.summary.review_chunks;
  if(kind==='missing-index')delete c.chunkIndex;if(kind==='wrong-index-type')c.chunkIndex='0';if(kind==='summary-proof')c.review2={...p.summary,proof:'f'.repeat(64)};if(kind==='summary-hash')c.review2={...p.summary,review_hash:'e'.repeat(64)};
  if(kind==='challenge')c.challenge='a'.repeat(64);if(kind==='stale-write')h.db.prepare('UPDATE accounts SET name_en=name_en WHERE id=?').run(c.bindings[0].accountId);
  if(kind==='partial-approval'){h.run(c);c=p.approve;}if(kind==='new-preview'){const {review1,...next}=p.first;assert.ok(review1);h.run({...next,protocol:'native-account-keys-review1-v1'});}
  if(kind==='missing-summary')delete c.review2;if(kind==='unexpected-field')c.skipReview=true;
  rejectsWithoutWrite(h,c);
 }finally{h.close();}
});

test('retry of the most recently read page is idempotent without skipping unread pages',()=>{
 const h=fixture({wide:true});try{const p=paged(h),first=h.run(p.request),retry=h.run(p.request);assert.deepEqual(retry,first);assert.ok(p.summary.review_chunks>2);rejectsWithoutWrite(h,{...p.request,chunkIndex:2});assert.deepEqual(snapshot(h).idempotency_records,[]);}finally{h.close();}
});

test('paged source and all signed fields become stale after audit failure rollback; fresh full review succeeds',()=>{
 const h=fixture({wide:true});try{
  const p=paged(h);readPages(h,p);const approval=h.run(p.approve);h.db.exec("CREATE TRIGGER reject_key_receipt BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_account_keys_bound' BEGIN SELECT RAISE(ABORT,'metadata-only');END");
  const c={...p.approve,protocol:'native-account-keys-approval2-v1',approval1:approval};rejectsWithoutWrite(h,c);h.db.exec('DROP TRIGGER reject_key_receipt');rejectsWithoutWrite(h,c);
  const fresh=paged(h);readPages(h,fresh);const a=h.run(fresh.approve);assert.equal(h.run({...fresh.approve,protocol:'native-account-keys-approval2-v1',approval1:a}).keys_bound,true);
 }finally{h.close();}
});

for(const stage of ['page','approval1','approval2'])test(`paged ${stage} rejects expired owner review without writes`,()=>{
 const h=fixture({wide:true}),clock=Date.now;try{const p=paged(h);let c=p.request;if(stage!=='page'){readPages(h,p);c=p.approve;}if(stage==='approval2')c={...p.approve,protocol:'native-account-keys-approval2-v1',approval1:h.run(p.approve)};Date.now=()=>p.summary.expires_at+1;rejectsWithoutWrite(h,c);}finally{Date.now=clock;h.close();}
});

for(const phase of ['page','approval1','approval2'])test(`paged ${phase} stays bound to current workspace owner and target generation`,()=>{
 const h=fixture({wide:true});try{const p=paged(h);let c=p.request;if(phase!=='page'){readPages(h,p);c=p.approve;}if(phase==='approval2')c={...p.approve,protocol:'native-account-keys-approval2-v1',approval1:h.run(p.approve)};h.db.prepare("UPDATE users SET status='suspended' WHERE id='definition-owner'").run();rejectsWithoutWrite(h,c);}finally{h.close();}
});

test('connection-bound pages cannot be recovered from another authority connection even when source and target hashes match',()=>{
 const h=fixture({wide:true}),other=fixture({wide:true});try{const p=paged(h);other.secret=h.secret;const target=reviewKeyTarget(other.db,p.first);assert.equal(target.targetHash,p.summary.target_hash);rejectsWithoutWrite(other,p.request);readPages(h,p);assert.equal(h.run(p.approve).approval1_recorded,true);}finally{h.close();other.close();}
});

test('receipt insertion failure rolls all proposed keys back before the audit can be persisted',()=>{
 const h=fixture();try{h.db.exec("CREATE TRIGGER reject_key_record BEFORE INSERT ON idempotency_records WHEN NEW.scope LIKE 'native-account-keys-v1:%' BEGIN SELECT RAISE(ABORT,'metadata-only-record');END");const c=approval2(h,command(h,{two:true}));rejectsWithoutWrite(h,c);assert.equal(h.db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_account_keys_bound'").get().n,0);}finally{h.close();}
});

test('a failure on the second account update rolls the first key back with no receipt or audit',()=>{
 const h=fixture();try{h.db.exec("CREATE TRIGGER reject_second_key BEFORE UPDATE OF system_key ON accounts WHEN NEW.system_key='inventory_transit' BEGIN SELECT RAISE(ABORT,'metadata-only-second-key');END");rejectsWithoutWrite(h,approval2(h,command(h,{two:true})));}finally{h.close();}
});

const originalAccount=a=>({id:a.id,companyId:a.companyId,systemKey:a.systemKey});
const noBusinessRows=h=>{for(const t of ['orders','sales_invoices','journal_entries','journal_lines','payment_receipts','inventory_movements'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);};

test('one owner approval follows two technical checks and a read-only preflight without a first human-approved field',()=>{
 const h=fixture();try{
  const c=command(h),first=review2(h,c),review=h.run(first),prepare={...first,protocol:'native-account-keys-prepare-v1',review2:review};const before=snapshot(h),ready=h.run(prepare);
  assert.deepEqual(snapshot(h),before);assert.equal(ready.technical_preflight_only,true);assert.equal(ready.human_approval_recorded,false);assert.equal(ready.owner_approvals_required,1);
  const commit={...first,protocol:'native-account-keys-approval2-v1',review2:review,approval1:ready,approved:true};const receipt=h.run(commit);assert.equal(receipt.owner_approvals_required,1);assert.equal(receipt.keys_bound,true);noBusinessRows(h);
 }finally{h.close();}
});

for(const kind of ['approved-false','missing-preflight','forged-preflight','stale-preflight','extra-human-approval'])test(`single-owner flow rejects ${kind}`,()=>{
 const h=fixture();try{const c=command(h),first=review2(h,c),review=h.run(first),prepare={...first,protocol:'native-account-keys-prepare-v1',review2:review},ready=h.run(prepare);let commit={...first,protocol:'native-account-keys-approval2-v1',review2:review,approval1:ready,approved:true};
  if(kind==='approved-false')commit.approved=false;if(kind==='missing-preflight')delete commit.approval1;if(kind==='forged-preflight')commit.approval1={...ready,proof:'a'.repeat(64)};if(kind==='stale-preflight')h.db.prepare('UPDATE accounts SET name_en=name_en WHERE id=?').run(c.bindings[0].accountId);if(kind==='extra-human-approval')commit={...prepare,approved:true};rejectsWithoutWrite(h,commit);noBusinessRows(h);
 }finally{h.close();}
});

test('single-owner paged preflight cannot prepare before all pages; one final approval succeeds',()=>{
 const h=fixture({wide:true});try{const p=paged(h),{approved,...pre}=p.approve;assert.equal(approved,true);const prepare={...pre,protocol:'native-account-keys-prepare-v1'};rejectsWithoutWrite(h,prepare);readPages(h,p);const ready=h.run(prepare);assert.equal(ready.human_approval_recorded,false);assert.equal(h.run({...p.approve,protocol:'native-account-keys-approval2-v1',approval1:ready}).owner_approvals_required,1);noBusinessRows(h);}finally{h.close();}
});

test('definition overlay accepts an exact audited account-key receipt without mutating source or canonical metadata',()=>{
 const h=fixture();try{const original=originalAccount(h.manifest.accounts[1]),originalJson=JSON.stringify(h.manifest);assert.equal(nativeAccountDefinitionKey(h.db,workspace,original),null);h.run(approval2(h,command(h)));const before=snapshot(h);assert.equal(nativeAccountDefinitionKey(h.db,workspace,original),'inventory_transit');assert.equal(JSON.stringify(h.manifest),originalJson);assert.deepEqual(snapshot(h),before);noBusinessRows(h);}finally{h.close();}
});

for(const kind of ['manual-key','foreign-workspace','foreign-company','foreign-account','tampered-audit','legacy-receipt','different-key','changed-original'])test(`definition overlay refuses ${kind} without writes`,()=>{
 const h=fixture();try{const original=originalAccount(h.manifest.accounts[1]);let ws=workspace;
  if(kind==='manual-key')h.db.prepare("UPDATE accounts SET system_key='inventory_transit' WHERE id=?").run(original.id);else h.run(approval2(h,command(h)));
  if(kind==='foreign-workspace')ws='f'.repeat(64);if(kind==='foreign-company')original.companyId='company-1';if(kind==='foreign-account')original.id='company-1:1000';if(kind==='tampered-audit')h.db.prepare("UPDATE audit_log SET metadata_json='{}' WHERE action='identity.native_account_keys_bound'").run();
  if(kind==='legacy-receipt'){const row=h.db.prepare('SELECT * FROM idempotency_records WHERE scope=?').get(scope),r=JSON.parse(row.response_json);delete r.provenance_contract;const j=JSON.stringify(r);h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(j,scope);h.db.prepare('UPDATE audit_log SET metadata_json=? WHERE id=?').run(j,row.idempotency_key);}
  if(kind==='different-key')h.db.prepare("UPDATE accounts SET system_key='tax:input' WHERE id=?").run(original.id);if(kind==='changed-original')original.systemKey='cash';const before=snapshot(h);assert.throws(()=>nativeAccountDefinitionKey(h.db,ws,original));assert.deepEqual(snapshot(h),before);noBusinessRows(h);
 }finally{h.close();}
});

test('definition reconciliation calls the receipt overlay and still preserves all original immutable field checks',()=>{
 const source=readFileSync(new URL('../src/auth/native-definition-reconcile-state.ts',import.meta.url),'utf8');assert.ok(source.includes("if(kind==='accounts')old.system_key=nativeAccountDefinitionKey"));assert.ok(source.includes('row[key]!==value'));assert.ok(source.includes('immutableFields(p,kind)'));assert.ok(source.includes('immutableSource(p,kind)'));
 const writes=readFileSync(new URL('../src/auth/native-definition-reconcile-mapping.ts',import.meta.url),'utf8');assert.ok(writes.includes('SET name_ar=?,name_en=?'));assert.ok(!writes.includes('SET system_key='));
});

test('inventory definitions resolve the warehouse posting account rather than aliasing the non-posting inventory control key',()=>{
 const h=fixture({transit:true});try{const before=snapshot(h),c=h.manifest.companies[0].id,w=h.manifest.warehouses[0].id,r=deferredInventoryAccounts(h.db,c,w);assert.equal(r.inventoryAccountId,h.manifest.accounts[1].id);assert.equal(r.transitAccountId,'neutral-transit-account');assert.equal(h.db.prepare('SELECT system_key FROM accounts WHERE id=?').get(r.inventoryAccountId).system_key,null);assert.equal(accountKeyContracts.inventory[2],0);assert.deepEqual(snapshot(h),before);noBusinessRows(h);}finally{h.close();}
});

for(const kind of ['wrong-company','missing-warehouse','inactive-warehouse','inactive-company','nonposting-inventory','inactive-inventory','nonasset-inventory','nonposting-transit','inactive-transit','missing-transit','same-account'])test(`inventory definition lookup rejects ${kind} with no effects`,()=>{
 const h=fixture({transit:true});try{let company=h.manifest.companies[0].id,warehouse=h.manifest.warehouses[0].id;
  if(kind==='wrong-company')company='company-1';if(kind==='missing-warehouse')warehouse='absent';if(kind==='inactive-warehouse')h.db.prepare('UPDATE warehouses SET is_active=0 WHERE id=?').run(warehouse);if(kind==='inactive-company')h.db.prepare('UPDATE companies SET is_active=0 WHERE id=?').run(company);
  if(kind==='nonposting-inventory')h.db.prepare('UPDATE accounts SET is_posting=0 WHERE id=?').run(h.manifest.accounts[1].id);if(kind==='inactive-inventory')h.db.prepare('UPDATE accounts SET is_active=0 WHERE id=?').run(h.manifest.accounts[1].id);if(kind==='nonasset-inventory')h.db.prepare("UPDATE accounts SET account_type='expense' WHERE id=?").run(h.manifest.accounts[1].id);
  if(kind==='nonposting-transit')h.db.prepare("UPDATE accounts SET is_posting=0 WHERE id='neutral-transit-account'").run();if(kind==='inactive-transit')h.db.prepare("UPDATE accounts SET is_active=0 WHERE id='neutral-transit-account'").run();if(kind==='missing-transit')h.db.prepare("UPDATE accounts SET system_key=NULL WHERE id='neutral-transit-account'").run();if(kind==='same-account')h.db.prepare("UPDATE warehouses SET inventory_account_id='neutral-transit-account' WHERE id=?").run(warehouse);
  const before=snapshot(h);assert.throws(()=>deferredInventoryAccounts(h.db,company,warehouse));assert.deepEqual(snapshot(h),before);noBusinessRows(h);
 }finally{h.close();}
});

test('failed-delivery guard compares exact configured account IDs and unchanged original amounts without executing the business service',()=>{
 const source=readFileSync(new URL('../src/accounting/failed-delivery.service.ts',import.meta.url),'utf8');assert.ok(source.includes('deferredInventoryAccounts(db,company,invoice.warehouse_id)'));assert.ok(source.includes('l.account_id===configured.inventoryAccountId'));assert.ok(source.includes('l.account_id===configured.transitAccountId'));assert.ok(!source.includes("l.system_key==='inventory'"));assert.ok(source.includes('l.credit_minor===cost&&l.debit_minor===0'));assert.ok(source.includes('l.debit_minor===cost&&l.credit_minor===0'));assert.ok(source.includes('lines.length!==2'));
});

// Deliberately unit-level: stage/owner-loading adapters are mocked so that
// migration 083 is never installed or exercised. Real 083 transport is OPEN.
function withMockedDefinitionStage(h,edit,work){
 const names=['verifyDefinitionOwner','currentNativeDefinitionManifest','stagedNativeDefinitionManifest'],saved=Object.fromEntries(names.map(k=>[k,definitionStore[k]])),previous=structuredClone(h.manifest),next=structuredClone(h.manifest);edit(next);
 definitionStore.verifyDefinitionOwner=()=>{};definitionStore.currentNativeDefinitionManifest=()=>previous;definitionStore.stagedNativeDefinitionManifest=()=>({manifest:next,json:JSON.stringify(next),orderedAccounts:next.accounts,orderedCostCenters:[]});
 try{return work({workspaceId:workspace,ownerId:'definition-owner'},previous,next);}finally{Object.assign(definitionStore,saved);}
}

test('mocked-stage definition state can review a label change after approved key binding without overwriting key or source history',()=>{
 const h=fixture();try{h.run(approval2(h,command(h)));const before=snapshot(h);withMockedDefinitionStage(h,next=>{next.accounts[1].nameEn='Reviewed label';},(c,previous,next)=>{const result=nativeDefinitionReconcileState(h.db,c);assert.equal(result.changedRecords,1);assert.equal(result.changes[0].row.system_key,'inventory_transit');assert.deepEqual(result.changes[0].fields.map(f=>f.field),['nameEn']);assert.equal(previous.accounts[1].systemKey,null);assert.equal(next.accounts[1].systemKey,null);});assert.deepEqual(snapshot(h),before);noBusinessRows(h);assert.equal(h.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get(),undefined);}finally{h.close();}
});

for(const kind of ['manual-key','immutable-code','type-change','key-change'])test(`mocked-stage definition state rejects ${kind} despite the receipt overlay`,()=>{
 const h=fixture();try{if(kind==='manual-key')h.db.prepare("UPDATE accounts SET system_key='inventory_transit' WHERE id=?").run(h.manifest.accounts[1].id);else h.run(approval2(h,command(h)));const before=snapshot(h);withMockedDefinitionStage(h,next=>{next.accounts[1].nameEn='Reviewed label';if(kind==='immutable-code')next.accounts[1].code='changed-code';if(kind==='type-change')next.accounts[1].type='expense';if(kind==='key-change')next.accounts[1].systemKey='inventory_transit';},c=>assert.throws(()=>nativeDefinitionReconcileState(h.db,c)));assert.deepEqual(snapshot(h),before);noBusinessRows(h);}finally{h.close();}
});
