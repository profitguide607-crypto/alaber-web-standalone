import test from 'node:test';
import assert from 'node:assert/strict';
import { definitionManifest,transfer,harness,workspace } from './fixtures/native-definition-http.mjs';

// Neutral company/chart/warehouse DEFINITIONS only, no balances, stock movements,
// invoices, purchases, journals, vouchers, orders or financial endpoint calls.
const count=(db,table)=>db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
async function stage(h,t){for(const c of t.chunks){const r=await h.send(c);assert.equal(r.status,200);assert.equal(r.body.chunk_hash,c.chunkHash);assert.equal(r.body.canonical_committed,false);}}

test('encrypted chunks stay noncanonical until an atomic definition commit, preserving IDs and currency support without grants',async()=>{
 const h=await harness();try{
  const m=definitionManifest(),t=transfer(m,256),baseline={companies:count(h.db,'companies'),accounts:count(h.db,'accounts'),warehouses:count(h.db,'warehouses')};
  assert.ok(t.totalChunks>1);assert.equal((await h.send(t.status)).body.received_indices.length,0);
  assert.equal((await h.send(t.chunks[0])).status,200);
  assert.equal((await h.send(t.commit)).status,409,'incomplete transfer cannot create partial canonical data');
  for(const [table,n]of Object.entries(baseline))assert.equal(count(h.db,table),n);
  await stage(h,t);const status=await h.send(t.status);assert.equal(status.body.received_indices.length,t.totalChunks);
  const result=await h.send(t.commit);assert.equal(result.status,200);assert.equal(result.body.definitions_imported,true);
  assert.equal(result.body.imported_companies,1);assert.equal(result.body.imported_accounts,2);assert.equal(result.body.imported_warehouses,1);assert.equal(result.body.imported_currency_support,4);
  for(const flag of ['grants_permissions','business_data_imported','authority_activated'])assert.equal(result.body[flag],false);
  assert.deepEqual(h.db.prepare('SELECT id,parent_account_id,currency_mode FROM accounts WHERE company_id=? ORDER BY code').all('local-definition-company').map(r=>({...r})),[
   {id:'local-definition-company:1000',parent_account_id:null,currency_mode:'multi'},
   {id:'local-definition-company:1310',parent_account_id:'local-definition-company:1000',currency_mode:'multi'}]);
  assert.equal(h.db.prepare('SELECT inventory_account_id FROM warehouses WHERE id=?').get(m.warehouses[0].id).inventory_account_id,m.accounts[1].id);
  const changes=h.db.prepare('SELECT total_changes() n').get().n;
  assert.deepEqual((await h.send(t.commit)).body,result.body,'discarded commit acknowledgment is recoverable');
  await stage(h,t);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,changes,'exact chunk/commit replays do not duplicate writes or audit');
  assert.equal(count(h.db,'user_company_access'),0);assert.equal(count(h.db,'user_company_roles'),0);
  assert.throws(()=>h.db.exec("UPDATE native_definition_chunks SET chunk_hash='x'"),/immutable/);
  assert.throws(()=>h.db.exec('DELETE FROM native_definition_imports'),/immutable/);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);
  const response=await fetch(h.root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(response.status,423);
  for(const table of ['orders','sales_invoices','journal_entries','inventory_movements'])assert.equal(count(h.db,table),0);
 }finally{await h.close();}
});

test('audit failure rolls back every canonical definition while keeping durable chunks for an exact retry',async()=>{
 const h=await harness();try{
  const t=transfer(definitionManifest(),400);await stage(h,t);const companies=count(h.db,'companies'),accounts=count(h.db,'accounts'),warehouses=count(h.db,'warehouses');
  h.db.exec(`CREATE TRIGGER fail_definition_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_definitions' BEGIN SELECT RAISE(ABORT,'definition-probe-only'); END;`);
  const failed=await h.send(t.commit);assert.equal(failed.status,409);assert.equal(JSON.stringify(failed.body).includes('probe-only'),false);
  assert.equal(count(h.db,'companies'),companies);assert.equal(count(h.db,'accounts'),accounts);assert.equal(count(h.db,'warehouses'),warehouses);assert.equal(count(h.db,'native_definition_imports'),0);
  assert.equal((await h.send(t.status)).body.received_indices.length,t.totalChunks);
  h.db.exec('DROP TRIGGER fail_definition_audit');assert.equal((await h.send(t.commit)).status,200);
 }finally{await h.close();}
});

for(const invalid of ['cycle','cross-company-parent','posting-parent','duplicate-code','wrong-inventory','cost-center','existing-company-code']){
 test(`definition ${invalid} is rejected without partial writes or overwritten target rows`,async()=>{
  const h=await harness();try{
   const m=definitionManifest();
   switch(invalid){
    case 'cycle':m.accounts[0].parentId=m.accounts[1].id;m.accounts[1].posting=false;break;
    case 'cross-company-parent':m.accounts[1].parentId='company-1:1000';break;
    case 'posting-parent':m.accounts[0].posting=true;break;
    case 'duplicate-code':m.accounts[1].code=m.accounts[0].code;break;
    case 'wrong-inventory':m.warehouses[0].inventoryAccountId=m.accounts[0].id;break;
    case 'cost-center':m.warehouses[0].costCenterId='missing-cost-center';break;
    case 'existing-company-code':m.companies[0].code='COMPANY1';break;
   }
   const before=h.db.prepare('SELECT * FROM companies ORDER BY id').all(),accounts=h.db.prepare('SELECT * FROM accounts ORDER BY id').all();
   const t=transfer(m);await stage(h,t);assert.ok([400,409].includes((await h.send(t.commit)).status));
   assert.deepEqual(h.db.prepare('SELECT * FROM companies ORDER BY id').all(),before);
   assert.deepEqual(h.db.prepare('SELECT * FROM accounts ORDER BY id').all(),accounts);assert.equal(count(h.db,'native_definition_imports'),0);
  }finally{await h.close();}
 });
}

test('staging is bound to owner, identity, digest and index; transfer changes cannot replace an accepted workspace',async()=>{
 const h=await harness();try{
  const t=transfer(definitionManifest());assert.equal((await h.send({...t.chunks[0],ownerId:'another-user'})).status,409);
  assert.equal((await h.send({...t.chunks[0],workspaceId:'a'.repeat(64)})).status,400);
  assert.equal((await h.send({...t.chunks[0],chunkHash:'b'.repeat(64)})).status,400);
  await stage(h,t);assert.equal((await h.send({...t.chunks[0],totalChunks:t.totalChunks+1})).status,409);
  assert.equal((await h.send(t.commit)).status,200);
  const changed=definitionManifest();changed.companies[0].nameAr='اسم جديد';const next=transfer(changed);
  assert.equal((await h.send(next.chunks[0])).status,409);assert.equal((await h.send(next.commit)).status,409);
  assert.equal(h.db.prepare('SELECT workspace_id FROM native_definition_imports').get().workspace_id,workspace);
 }finally{await h.close();}
});

test('a chart larger than the old single identity envelope transfers in bounded chunks without dropping definitions',async()=>{
 const h=await harness();try{
  const m=definitionManifest(),leaf=m.accounts[1];
  for(let i=0;i<1500;i++)m.accounts.push({...leaf,id:`local-definition-company:extra-${i}`,code:`EXTRA-${i}`,source:{note:'neutral-definition-preservation-'.repeat(8)}});
  const t=transfer(m);assert.ok(t.bytes.length>512*1024);assert.ok(t.totalChunks>1);
  await stage(h,t);const result=await h.send(t.commit);assert.equal(result.status,200);assert.equal(result.body.imported_accounts,1502);
  assert.equal(h.db.prepare('SELECT count(*) n FROM accounts WHERE company_id=?').get(m.companies[0].id).n,1502);
  for(const table of ['orders','sales_invoices','journal_entries','inventory_movements'])assert.equal(count(h.db,table),0);
 }finally{await h.close();}
});
