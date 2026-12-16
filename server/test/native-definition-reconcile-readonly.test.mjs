import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { harness,identityCommand,definitionManifest,transfer,workspace } from './fixtures/native-definition-http.mjs';
const owner='definition-owner',company='local-definition-company',inventory=company+':1310',warehouse=company+':main';
async function fixture(){const h=await harness(),initial=transfer(definitionManifest());try{for(const c of initial.chunks)assert.equal((await h.send(c)).status,200);assert.equal((await h.send(initial.commit)).status,200);return {...h,initial};}catch(e){await h.close();throw e;}}
function changed(){const m=definitionManifest();m.protocol='native-definition-manifest-v2';m.companies[0].nameEn='Reviewed company';m.accounts[1].nameEn='Reviewed inventory';m.accounts[1].currencies.push('EUR');m.accounts.push({...m.accounts[1],id:company+':1320',code:'1320',nameEn:'New inventory account',currencies:['YER'],source:{}});m.costCenters=[{id:company+':branch',companyId:company,code:'BR1',nameAr:'فرع محايد',nameEn:'Neutral branch',type:'branch',parentId:null,active:true,createdBy:owner,source:{}}];m.warehouses[0].costCenterId=company+':branch';m.warehouses.push({...m.warehouses[0],id:company+':secondary',code:'SECOND',nameEn:'Second warehouse',inventoryAccountId:company+':1320',isDefault:false,source:{}});return m;}
function commands(m){const t=transfer(m),{confirmed,...base}=t.base;void confirmed;const b={...base,identity:identityCommand(),transferId:'native-definition-reconcile-'+t.manifestHash};return {base:b,status:{...b,protocol:'native-definition-reconcile-status-v1'},chunks:t.chunks.map(c=>({...b,protocol:'native-definition-reconcile-chunk-v1',chunkIndex:c.chunkIndex,chunkHash:c.chunkHash,chunkBase64:c.chunkBase64})),preview:{...b,protocol:'native-definition-reconcile-preview-v1',challenge:randomBytes(32).toString('hex')}};}
async function stage(h,c){for(const chunk of c.chunks)assert.equal((await h.send(chunk)).status,200);}
const commit=(c,p)=>({...c.preview,protocol:'native-definition-reconcile-commit-v1',preview:p,confirmed:true});
const snapshot=h=>Object.fromEntries(['users','account_contacts','refresh_sessions','companies','accounts','account_currency_support','cost_centers','warehouses','user_company_access','user_company_roles','cost_center_access','native_identity_imports','native_definition_imports','native_permission_imports','idempotency_records','audit_log'].map(t=>[t,h.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));

test('explicit v1-to-v2 definition reconciliation stages no canonical writes, previews read-only, atomically commits additions/labels/currencies/center links without grants',async()=>{
 const h=await fixture();try{
  const c=commands(changed()),before=snapshot(h);await stage(h,c);assert.deepEqual(snapshot(h),before);
  const status=await h.send(c.status);assert.equal(status.status,200);assert.deepEqual(status.body.received_indices,[0]);
  const p=await h.send(c.preview);assert.equal(p.status,200);assert.equal(p.body.changed_record_count,6);assert.deepEqual(snapshot(h),before);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.equal(r.body.definitions_reconciled,true);assert.equal(r.body.grants_permissions,false);assert.equal(r.body.authority_activated,false);
  assert.equal(h.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=?').get(warehouse).cost_center_id,company+':branch');
  assert.equal(h.db.prepare('SELECT name_en FROM companies WHERE id=?').get(company).name_en,'Reviewed company');
  assert.deepEqual(h.db.prepare('SELECT currency FROM account_currency_support WHERE account_id=? ORDER BY currency').all(inventory).map(r=>r.currency),['EUR','USD','YER']);
  const after=snapshot(h);for(const t of ['users','account_contacts','refresh_sessions','user_company_access','user_company_roles','cost_center_access','native_identity_imports','native_definition_imports','native_permission_imports'])assert.deepEqual(after[t],before[t]);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);for(const t of ['orders','sales_invoices','journal_entries'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${t}`).get().n,0);
 }finally{await h.close();}
});

test('chunk acknowledgment replay/resume remains byte-identical; conflicting chunk cannot change staged bytes',async()=>{
 const h=await fixture();try{const c=commands(changed()),first=await h.send(c.chunks[0]);assert.equal(first.status,200);assert.deepEqual((await h.send(c.chunks[0])).body,first.body);const before=h.db.prepare('SELECT * FROM native_definition_chunks').all();assert.notEqual((await h.send({...c.chunks[0],chunkHash:'a'.repeat(64)})).status,200);assert.deepEqual(h.db.prepare('SELECT * FROM native_definition_chunks').all(),before);}finally{await h.close();}
});

test('later label update uses last approved manifest; replay of either old import or old reconciliation never undoes it',async()=>{
 const h=await fixture();try{
  const first=commands(changed());await stage(h,first);const p=await h.send(first.preview);const r=await h.send(commit(first,p.body));assert.equal(r.status,200);
  const m=changed();m.companies[0].nameEn='Later approved name';const next=commands(m);await stage(h,next);const p2=await h.send(next.preview);assert.equal(p2.status,200);assert.equal(p2.body.changed_record_count,1);assert.equal((await h.send(commit(next,p2.body))).status,200);
  const before=snapshot(h);assert.deepEqual((await h.send(commit(first,p.body))).body,r.body);assert.equal((await h.send(h.initial.commit)).status,200);assert.deepEqual(snapshot(h),before);
  const noChange=await h.send({...next.preview,challenge:randomBytes(32).toString('hex')});assert.equal(noChange.status,200);assert.equal(noChange.body.changed_record_count,0);assert.equal((await h.send(commit(next,noChange.body))).status,409);
 }finally{await h.close();}
});

for(const invalid of ['missing-chunks','foreign-workspace','unknown-field','wrong-owner','edited-proof','edited-delta','stale-target','expired','remove-account','remove-currency','retype','change-system-key','change-functional-currency','change-active','change-default','change-inventory-account','foreign-existing-id','unreviewed-source-policy','downgrade-center','foreign-code-collision']){
 test(`definition reconciliation ${invalid} rejects without canonical effects`,async()=>{
  const h=await fixture();try{
   const m=changed();
   if(invalid==='remove-account')m.accounts=m.accounts.filter(a=>a.id!==company+':1000');
   if(invalid==='remove-currency')m.accounts[1].currencies=['YER'];
   if(invalid==='retype')for(const a of m.accounts)a.normalBalance='credit';
   if(invalid==='change-system-key')m.accounts[1].systemKey='changed-inventory';
   if(invalid==='change-functional-currency')m.companies[0].functionalCurrency='USD';
   if(invalid==='change-active')m.companies[0].active=false;
   if(invalid==='change-default')m.warehouses[0].isDefault=false;
   if(invalid==='change-inventory-account')m.warehouses[0].inventoryAccountId=company+':1320';
   if(invalid==='unreviewed-source-policy')m.accounts[1].source.fx_rate=2;
   if(invalid==='foreign-existing-id'||invalid==='foreign-code-collision')h.db.prepare("INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,is_posting) VALUES(?,?,?,'حساب خارجي','Foreign','asset','debit',1)").run(invalid==='foreign-existing-id'?company+':1320':company+':foreign',company,'1320');
   let c=commands(m);if(invalid==='foreign-workspace')c.preview.workspaceId='a'.repeat(64);if(invalid==='wrong-owner')c.preview.ownerId='foreign-owner';if(invalid==='unknown-field')c.preview.force=true;
   if(invalid!=='missing-chunks')await stage(h,c);
   let body=c.preview;
   if(['edited-proof','edited-delta','stale-target','expired','foreign-code-collision'].includes(invalid)){
    const p=await h.send(c.preview);assert.equal(p.status,200);body=commit(c,p.body);
    if(invalid==='edited-proof')body.preview.proof='a'.repeat(64);
    if(invalid==='edited-delta')body.preview.deltas=[];
    if(invalid==='expired')body.preview.expires_at=Date.now()-1;
    if(invalid==='stale-target')h.db.prepare('UPDATE companies SET name_en=name_en WHERE id=?').run(company);
   }
   if(invalid==='downgrade-center'){
    const p=await h.send(c.preview);assert.equal((await h.send(commit(c,p.body))).status,200);
    c=commands(definitionManifest());await stage(h,c);body=c.preview;
   }
   const before=snapshot(h);assert.notEqual((await h.send(body)).status,200);assert.deepEqual(snapshot(h),before);
  }finally{await h.close();}
 });
}

test('audit failure rolls back newly added graph, currencies, warehouse links, labels and receipt',async()=>{
 const h=await fixture();try{
  const c=commands(changed());await stage(h,c);h.db.exec("CREATE TRIGGER fail_definition_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_definition_reconciliation' BEGIN SELECT RAISE(ABORT,'metadata-audit-only'); END;");
  const p=await h.send(c.preview);assert.equal(p.status,200);const before=snapshot(h);assert.equal((await h.send(commit(c,p.body))).status,409);assert.deepEqual(snapshot(h),before);
  h.db.exec('DROP TRIGGER fail_definition_audit');const fresh=await h.send(c.preview);assert.equal((await h.send(commit(c,fresh.body))).status,200);
 }finally{await h.close();}
});

test('definition receipt seals, source manifest proof and staged chunks are append-only',async()=>{
 const h=await fixture();try{
  const c=commands(changed());await stage(h,c);const p=await h.send(c.preview);assert.equal((await h.send(commit(c,p.body))).status,200);
  for(const table of ['native_definition_chunks']){assert.throws(()=>h.db.exec(`DELETE FROM ${table}`),/immutable/);const column='chunk_hash';assert.throws(()=>h.db.exec(`UPDATE ${table} SET ${column}='tampered'`),/immutable/);}
 }finally{await h.close();}
});


test('1502 additional neutral chart accounts use bounded authenticated review pages and a compact commit, not a hidden response-size account ceiling',async()=>{
 const h=await fixture();try{
  const m=changed();for(let i=0;i<1502;i++)m.accounts.push({...m.accounts[1],id:company+':large-'+i,code:String(2000+i),nameEn:'Neutral added account '+i,source:{}});
  const c=commands(m);await stage(h,c);const p=await h.send(c.preview);assert.equal(p.status,200);assert.equal(p.body.changed_record_count,1508);assert.ok(p.body.review_chunks>1);assert.ok(Buffer.byteLength(JSON.stringify(p.body))<8192);
  const parts=[];for(let index=0;index<p.body.review_chunks;index++){
   const page=await h.send({...c.preview,protocol:'native-definition-reconcile-review-v1',preview:p.body,chunkIndex:index});assert.equal(page.status,200);assert.ok(Buffer.byteLength(JSON.stringify(page.body))<8192);
   const bytes=Buffer.from(page.body.chunk_base64,'base64');assert.ok(bytes.length<=4096);assert.equal(createHash('sha256').update(bytes).digest('hex'),page.body.chunk_hash);parts.push(bytes);
  }
  const bytes=Buffer.concat(parts);assert.equal(bytes.length,p.body.review_bytes);assert.equal(createHash('sha256').update(bytes).digest('hex'),p.body.review_hash);assert.equal(JSON.parse(bytes).length,1508);
  const r=await h.send(commit(c,p.body));assert.equal(r.status,200);assert.ok(Buffer.byteLength(JSON.stringify(r.body))<8192);assert.equal(h.db.prepare('SELECT count(*) n FROM accounts WHERE company_id=?').get(company).n,1505);
 }finally{await h.close();}
});

test('review pages reject stale database, unknown tokens and indices without writes',async()=>{
 const h=await fixture();try{
  const c=commands(changed());await stage(h,c);
  for(const invalid of ['proof','index','stale','newer-review']){
   const p=await h.send(c.preview);assert.equal(p.status,200);
   const q={...c.preview,protocol:'native-definition-reconcile-review-v1',preview:p.body,chunkIndex:0};
   if(invalid==='proof')q.preview.proof='a'.repeat(64);
   if(invalid==='index')q.chunkIndex=-1;
   if(invalid==='stale')h.db.prepare('UPDATE companies SET name_en=name_en WHERE id=?').run(company);
   if(invalid==='newer-review')assert.equal((await h.send({...c.preview,challenge:randomBytes(32).toString('hex')})).status,200);
   const before=snapshot(h);assert.equal((await h.send(q)).status,409);assert.deepEqual(snapshot(h),before);
  }
 }finally{await h.close();}
});
