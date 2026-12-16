import test from 'node:test';
import assert from 'node:assert/strict';
import {definitionManifest,transfer,harness} from './fixtures/native-definition-http.mjs';
import centerValidator from '../dist/auth/native-cost-center-definitions.js';
const company='local-definition-company',root=company+':branch',child=company+':department';
function manifest(){
 const m=definitionManifest();m.protocol='native-definition-manifest-v2';
 m.costCenters=[
  {id:child,companyId:company,code:'DEPT',nameAr:'قسم محايد',nameEn:'Neutral department',type:'department',parentId:root,active:true,createdBy:'definition-owner',source:{id:child,_company:company,local_pending:false}},
  {id:root,companyId:company,code:'BRANCH',nameAr:'فرع محايد',nameEn:'Neutral branch',type:'branch',parentId:null,active:true,createdBy:'definition-owner',source:{id:root,company_id:company,note:'original retained metadata'}}];
 m.warehouses[0].costCenterId=root;return m;
}
async function stage(h,m){const t=transfer(m,700);for(const c of t.chunks)assert.equal((await h.send(c)).status,200);return t;}
const snapshot=db=>Object.fromEntries(['companies','accounts','warehouses','cost_centers','cost_center_access','native_definition_imports','user_company_access','user_company_roles','users'].map(t=>[t,db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()]));

test('sealed v2 adopts exact parent-first cost centers and warehouse link in the existing definition transaction without access grants',async()=>{
 const h=await harness();try{
  const m=manifest(),t=await stage(h,m),before=snapshot(h.db);assert.equal(before.cost_centers.length,0);
  const result=await h.send(t.commit);assert.equal(result.status,200);assert.equal(result.body.imported_cost_centers,2);
  for(const k of ['grants_permissions','business_data_imported','authority_activated'])assert.equal(result.body[k],false);
  assert.deepEqual(h.db.prepare('SELECT id,company_id,parent_id,created_by FROM cost_centers ORDER BY code').all().map(r=>({...r})),[
   {id:root,company_id:company,parent_id:null,created_by:'definition-owner'},{id:child,company_id:company,parent_id:root,created_by:'definition-owner'}]);
  assert.equal(h.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=?').get(m.warehouses[0].id).cost_center_id,root);
  assert.equal(h.db.prepare('SELECT count(*) n FROM cost_center_access').get().n,0);assert.equal(h.db.prepare('SELECT count(*) n FROM user_company_roles').get().n,0);
  const changes=h.db.prepare('SELECT total_changes() n').get().n,after=snapshot(h.db);assert.deepEqual((await h.send(t.commit)).body,result.body);assert.deepEqual(snapshot(h.db),after);assert.equal(h.db.prepare('SELECT total_changes() n').get().n,changes);
  const chunks=h.db.prepare('SELECT chunk_base64 FROM native_definition_chunks ORDER BY chunk_index').all();
  const original=JSON.parse(Buffer.concat(chunks.map(c=>Buffer.from(c.chunk_base64,'base64'))).toString('utf8'));assert.deepEqual(original.costCenters,m.costCenters);
  for(const table of ['orders','sales_invoices','journal_entries','inventory_movements'])assert.equal(h.db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
  const response=await fetch(h.root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:'{}'});assert.equal(response.status,423);
  assert.deepEqual(h.db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{await h.close();}
});
for(const invalid of ['cycle','cross-parent','missing-parent','inactive-parent','duplicate-id','duplicate-code','invalid-type','long-name','source-company','source-id','source-name','source-active','source-parent','source-creator','legacy-pending','invalid-creator','missing-branch','inactive-branch','wrong-branch-type','cross-company-branch','v1-extra-field','existing-target']){
 test(`cost-center ${invalid} rejects without canonical partial definitions`,async()=>{
  const h=await harness();try{
   const m=manifest();switch(invalid){
    case 'cycle':m.costCenters[1].parentId=child;break;
    case 'cross-parent':m.companies.push({...m.companies[0],id:'other-company',code:'OTHER'});m.costCenters[0].companyId='other-company';m.costCenters[0].source={};break;
    case 'missing-parent':m.costCenters[0].parentId='missing-center';break;
    case 'inactive-parent':m.costCenters[1].active=false;break;
    case 'duplicate-id':m.costCenters.push({...m.costCenters[0],code:'UNIQUE'});break;
    case 'duplicate-code':m.costCenters[0].code=m.costCenters[1].code;break;
    case 'invalid-type':m.costCenters[0].type='admin';break;
    case 'long-name':m.costCenters[0].nameAr='x'.repeat(121);break;
    case 'source-company':m.costCenters[0].source.company_id='company-1';break;
    case 'source-id':m.costCenters[0].source.id='different';break;
    case 'source-name':m.costCenters[0].source.name_ar='different-name';break;
    case 'source-active':m.costCenters[0].source.is_active=0;break;
    case 'source-parent':m.costCenters[0].source.parent_id=null;break;
    case 'source-creator':m.costCenters[0].source.created_by=null;break;
    case 'legacy-pending':m.costCenters[0].source.local_pending=true;break;
    case 'invalid-creator':m.costCenters[0].createdBy='missing-user';break;
    case 'missing-branch':m.warehouses[0].costCenterId='missing';break;
    case 'inactive-branch':m.costCenters[0].parentId=null;m.costCenters[1].active=false;break;
    case 'wrong-branch-type':m.costCenters[1].type='project';break;
    case 'cross-company-branch':m.companies.push({...m.companies[0],id:'other-company',code:'OTHER'});m.costCenters[1].companyId='other-company';m.costCenters[1].source={};m.costCenters[0].parentId=null;break;
    case 'v1-extra-field':m.protocol='native-definition-manifest-v1';break;
    case 'existing-target':h.db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES(?,'company-1','OWNED','فرع قائم','Existing branch','branch')").run(root);break;
   }
   const before=snapshot(h.db),t=await stage(h,m);assert.ok([400,409].includes((await h.send(t.commit)).status));assert.deepEqual(snapshot(h.db),before);
  }finally{await h.close();}
 });
}

test('cost-center audit failure rolls back centers, canonical warehouse/chart/company and receipt; staged exact retry succeeds',async()=>{
 const h=await harness();try{
  const t=await stage(h,manifest()),before=snapshot(h.db);
  h.db.exec("CREATE TRIGGER fail_center_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_definitions' BEGIN SELECT RAISE(ABORT,'cost-center-metadata-failure'); END;");
  const r=await h.send(t.commit);assert.equal(r.status,409);assert.equal(JSON.stringify(r).includes('metadata-failure'),false);assert.deepEqual(snapshot(h.db),before);
  h.db.exec('DROP TRIGGER fail_center_audit');assert.equal((await h.send(t.commit)).status,200);
 }finally{await h.close();}
});

test('v1 receipt remains unchanged and a later v2 manifest cannot overwrite its immutable binding',async()=>{
 const h=await harness();try{
  const t=await stage(h,definitionManifest()),r=await h.send(t.commit);assert.equal(r.status,200);assert.equal('imported_cost_centers' in r.body,false);
  const before=snapshot(h.db),v2=transfer(manifest());assert.equal((await h.send(v2.chunks[0])).status,409);assert.deepEqual((await h.send(t.commit)).body,r.body);assert.deepEqual(snapshot(h.db),before);
 }finally{await h.close();}
});

test('iterative center validation supports a deep neutral hierarchy without recursive stack overflow',()=>{
 const rows=[];for(let i=0;i<2500;i++)rows.push({id:'center-'+i,companyId:company,code:'C-'+i,nameAr:'مركز محايد',nameEn:'Neutral center',type:'department',parentId:i===0?null:'center-'+(i-1),active:true,createdBy:null,source:{}});
 const ordered=centerValidator.validateNativeCostCenters(rows.reverse(),new Set([company]));assert.equal(ordered.length,2500);assert.equal(ordered[0].id,'center-0');assert.equal(ordered.at(-1).id,'center-2499');
});
