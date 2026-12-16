import test from 'node:test';
import assert from 'node:assert/strict';
import {settingsFixture,copy,noBusiness,snapshot,workspace} from './fixtures/native-company-settings.mjs';
import {settingsHistory,acceptedCompanySettings} from '../dist/accounting/native-company-settings-journal.js';
import {currentNativeDefinitionManifest} from '../dist/auth/native-definition-reconcile-storage.js';
import {nativeTaxHistory} from '../dist/accounting/native-company-tax-consumer.js';
import {TaxPolicyService} from '../dist/accounting/tax-policy.service.js';
const reject=(h,c)=>{const before=snapshot(h.db);assert.throws(()=>h.settings(c));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);};
const assert82=h=>{assert.equal(h.db.prepare('SELECT count(*) n FROM schema_migrations').get().n,84);assert.ok(h.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get());noBusiness(h.db);};
for(const kind of ['profile','tax'])test(`${kind} stages immutable metadata, performs two checks and full review, then one explicit consent atomically`,()=>{
 const h=settingsFixture();try{const source=h[kind](),prepared=h.prepare(kind,source),before=snapshot(h.db);assert.equal(prepared.preflight.human_approval_recorded,false);assert.equal(prepared.preflight.owner_confirmations_required,1);assert.equal(h.db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.native_company_settings_reconciled'").get().n,0);
 const receipt=h.settings(prepared);assert.equal(receipt.settings_reconciled,true);assert.equal(receipt.authority_activated,false);assert.equal(settingsHistory(h.db,workspace,h.company,kind).latest.sourceJson,JSON.stringify(source));assert82(h);reject(h,prepared);assert.notDeepEqual(snapshot(h.db),before);}finally{h.close();}
});
test('profile overlays chain twice and a following unchanged definition reconciliation cannot revert approved company metadata',()=>{
 const h=settingsFixture();try{let p=h.profile();h.settings(h.prepare('profile',p));p=copy(p);p.company.name_en='Second original company';h.settings(h.prepare('profile',p));const manifest=currentNativeDefinitionManifest(h.db,workspace);assert.equal(manifest.companies[0].nameEn,p.company.name_en);const next=copy(manifest);next.accounts[1].nameEn='Explicit changed account';assert.equal(h.run(h.preview(next)).definitions_reconciled,true);assert.equal(currentNativeDefinitionManifest(h.db,workspace).companies[0].nameEn,p.company.name_en);assert82(h);}finally{h.close();}
});
test('absent profile optional fields preserve the nonempty target; logo references are retained but never published or assigned',()=>{
 const h=settingsFixture();try{h.db.prepare("UPDATE companies SET address_line='Existing address',logo_url='private:existing' WHERE id=?").run(h.company);const p=h.profile();delete p.company.address_line;p.company.logo_url='file:///private/source-image.png';const receipt=h.settings(h.prepare('profile',p));assert.equal(receipt.logo_reference_deferred,true);const row=h.db.prepare('SELECT address_line,logo_url FROM companies WHERE id=?').get(h.company);assert.equal(row.address_line,'Existing address');assert.equal(row.logo_url,'private:existing');assert.equal(acceptedCompanySettings(h.db,h.company,'profile').source.company.logo_url,p.company.logo_url);assert82(h);}finally{h.close();}
});
test('tax imports original IDs, effective dates, revisions, actors and real original approved evidence without invoking retrospective edit APIs',()=>{
 const h=settingsFixture();try{const source=h.tax(),r=h.settings(h.prepare('tax',source));assert.equal(r.source_rules,1);const row=h.db.prepare('SELECT * FROM tax_rules WHERE id=?').get(source.rules[0].id),version=h.db.prepare('SELECT * FROM tax_settings_versions WHERE id=?').get(source.versions[0].id);assert.equal(row.approval_status,'approved');assert.equal(row.created_at,source.audits[1].at);assert.equal(version.effective_from,'2024-01-01');assert.equal(version.updated_by,h.owner);assert.equal(version.revision,2);assert.equal(h.db.prepare('SELECT * FROM tax_settings WHERE company_id=?').get(h.company).revision,2);assert.equal(nativeTaxHistory(h.db,h.company).projected.rules[0].id,row.id);assert82(h);}finally{h.close();}
});
test('disabled absent tax source remains explicitly unconfigured, with no invented version, approval or effective date',()=>{
 const h=settingsFixture();try{const source={protocol:'native-company-tax-source-v1',companyId:h.company,head:null,versions:[],rules:[],audits:[]};h.settings(h.prepare('tax',source));const row=h.db.prepare('SELECT * FROM tax_settings WHERE company_id=?').get(h.company);assert.equal(row.enabled,0);assert.equal(row.effective_from,null);assert.equal(row.updated_by,null);assert.equal(h.db.prepare('SELECT count(*) n FROM tax_settings_versions WHERE company_id=?').get(h.company).n,0);assert.equal(nativeTaxHistory(h.db,h.company).projected.head,null);assert82(h);}finally{h.close();}
});
test('an original draft stays draft and a later explicitly proven original approval can transition only that imported draft',()=>{
 const h=settingsFixture();try{h.settings(h.prepare('tax',h.tax(false)));assert.equal(h.db.prepare('SELECT approval_status FROM tax_rules WHERE company_id=?').get(h.company).approval_status,'draft');const next=h.tax(true),prior=h.tax(false);next.head=prior.head;next.versions=prior.versions;next.audits[0]=prior.audits[0];h.settings(h.prepare('tax',next));assert.equal(h.db.prepare('SELECT approval_status FROM tax_rules WHERE company_id=?').get(h.company).approval_status,'approved');assert.equal(settingsHistory(h.db,workspace,h.company,'tax').entries.length,2);assert82(h);}finally{h.close();}
});
for(const kind of ['conflicting-profile-alias','foreign-profile','changed-company-code','invalid-country','missing-approval-audit','forged-approval-actor','forged-draft-data','wrong-tax-rate','wrong-account','source-head-mismatch','duplicate-version','extra-audit','unsupported-scope','overlap-rules'])test(`settings source rejects ${kind} without canonical/audit writes`,()=>{
 const h=settingsFixture();try{let domain=kind.includes('profile')||kind==='changed-company-code'||kind==='invalid-country'?'profile':'tax',source=h[domain]();
 if(kind==='conflicting-profile-alias')source.profile={id:h.company,nameEn:'Conflicting cache'};if(kind==='foreign-profile')source.profile={company_id:'foreign'};if(kind==='changed-company-code')source.company.code='foreign';if(kind==='invalid-country')source.company.country_code='invalid';
 if(kind==='missing-approval-audit')source.audits=source.audits.filter(a=>a.action!=='tax.sales.approved');if(kind==='forged-approval-actor')source.rules[0].approved_by='not-original-owner';if(kind==='forged-draft-data')source.audits.find(a=>a.action==='tax.sales.draft').data.rate_bps=999;if(kind==='wrong-tax-rate')source.rules[0].rate_bps=20000;if(kind==='wrong-account')source.rules[0].output_account_id=h.manifest.accounts[1].id;if(kind==='source-head-mismatch')source.head.enabled=false;if(kind==='duplicate-version')source.versions.push(copy(source.versions[0]));if(kind==='extra-audit')source.audits.push({...copy(source.audits[0]),id:'unknown'});if(kind==='unsupported-scope')source.rules[0].scope='purchases';if(kind==='overlap-rules'){const r=copy(source.rules[0]);r.code='OTHER';r.id=h.company+':OTHER:'+r.effective_from;source.rules.push(r);}
 const base=h.stage(domain,source);reject(h,{...base,protocol:'native-company-settings-review1-v1',challenge:'a'.repeat(64)});}finally{h.close();}
});
for(const kind of ['audit','seal','receipt','canonical'])test(`${kind} failure rolls canonical settings and all approval evidence back`,()=>{
 const h=settingsFixture();try{const c=h.prepare('tax',h.tax());if(kind==='audit')h.db.exec("CREATE TEMP TRIGGER fail_settings_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_company_settings_reconciled' BEGIN SELECT RAISE(ABORT,'audit failure');END");if(kind==='seal')h.db.exec("CREATE TEMP TRIGGER fail_settings_seal BEFORE INSERT ON native_definition_chunks WHEN NEW.transfer_id LIKE 'native-company-settings-seal-%' BEGIN SELECT RAISE(ABORT,'seal failure');END");if(kind==='receipt')h.db.exec("CREATE TEMP TRIGGER fail_settings_receipt BEFORE INSERT ON idempotency_records WHEN NEW.scope LIKE 'native-company-settings-v1:%' BEGIN SELECT RAISE(ABORT,'receipt failure');END");if(kind==='canonical')h.db.exec("CREATE TEMP TRIGGER fail_tax_version BEFORE INSERT ON tax_settings_versions BEGIN SELECT RAISE(ABORT,'version failure');END");reject(h,c);}finally{h.close();}
});
for(const kind of ['stale-target','owner-suspended','forged-first','forged-second','forged-preflight','expired','no-approval'])test(`final settings consent rejects ${kind} with no side effects`,()=>{
 const h=settingsFixture();try{const c=h.prepare('profile',h.profile());if(kind==='stale-target')h.db.prepare("UPDATE companies SET city='Changed before approval' WHERE id=?").run(h.company);if(kind==='owner-suspended')h.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(h.owner);if(kind==='forged-first')c.review1.proof='0'.repeat(64);if(kind==='forged-second')c.review2.proof='0'.repeat(64);if(kind==='forged-preflight')c.preflight.proof='0'.repeat(64);if(kind==='expired')c.review1.expires_at=Date.now()-1;if(kind==='no-approval')c.approved=false;reject(h,c);}finally{h.close();}
});
for(const kind of ['receipt-and-audit-removed','source-json-rewritten','rule-missing','version-drift'])test(`tax consumers refuse ${kind} without making an old source current`,()=>{
 const h=settingsFixture();try{h.settings(h.prepare('tax',h.tax()));const scope='native-company-settings-v1:'+workspace+':'+h.company+':tax',row=h.db.prepare('SELECT * FROM idempotency_records WHERE scope=?').get(scope),e=JSON.parse(row.response_json);if(kind==='receipt-and-audit-removed'){h.db.prepare('DELETE FROM idempotency_records WHERE scope=?').run(scope);h.db.prepare('DELETE FROM audit_log WHERE id=?').run(e.receipt.operation_id);}if(kind==='source-json-rewritten'){e.sourceJson+=' ';h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(JSON.stringify(e),scope);}if(kind==='rule-missing'){h.db.exec('DROP TRIGGER approved_tax_rule_no_delete');h.db.prepare('DELETE FROM tax_rules WHERE company_id=?').run(h.company);}if(kind==='version-drift')h.db.prepare("UPDATE tax_settings_versions SET display_mode='line' WHERE company_id=?").run(h.company);const before=snapshot(h.db);assert.throws(()=>nativeTaxHistory(h.db,h.company));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);}finally{h.close();}
});
test('settings source preserves exact JSON bytes rather than requiring parser-specific fractional formatting',()=>{
 const h=settingsFixture();try{const source=h.tax(),json=JSON.stringify(source).replace('"ratePercent":5','"ratePercent":5.0');h.settings(h.prepare('tax',source,json));assert.equal(acceptedCompanySettings(h.db,h.company,'tax').sourceJson,json);assert82(h);}finally{h.close();}
});
test('existing authorized tax reader retains original approval evidence without inventing a new approval actor',()=>{
 const h=settingsFixture();try{h.settings(h.prepare('tax',h.tax()));const service=new TaxPolicyService({database:h.db},{assertCompanyPermission:()=>{}});const rows=service.rules(h.owner,h.company);assert.equal(rows[0].native_source_approved_by,h.owner);assert.equal(rows[0].native_source_approval_status,'approved');assert.equal(service.settings(h.owner,h.company).revision,2);assert82(h);}finally{h.close();}
});

test('tax metadata spans immutable source chunks and bounded UTF-8 review pages before consent',()=>{
 const h=settingsFixture();try{
  const source=h.tax(false),base=copy(source.rules[0]),at=source.audits[1].at;
  for(let i=1;i<=65;i++){
   const rule={...copy(base),code:'DRAFT'+i,id:h.company+':DRAFT'+i+':'+base.effective_from,name_ar:'ضريبة أصلية محايدة '.repeat(5).trim()};
   source.rules.push(rule);source.audits.push({id:'tax.sales.draft:'+rule.id,_company:h.company,actor_id:h.owner,action:'tax.sales.draft',resource_id:rule.id,data:copy(rule),at});
  }
  const command=h.prepare('tax',source);assert.ok(command.totalChunks>1);assert.ok(command.review2.review_chunks>1);
  const result=h.settings(command);assert.equal(result.source_rules,66);assert.equal(settingsHistory(h.db,workspace,h.company,'tax').latest.source.rules.length,66);assert82(h);
 }finally{h.close();}
});
for(const kind of ['extra-command-field','cross-company','cross-workspace','missing-pages','unknown-review-page'])test(`staging and consent reject ${kind} without canonical mutation`,()=>{
 const h=settingsFixture();try{
  const base={...h.stage('tax',h.tax()),challenge:'a'.repeat(64)},review1=h.settings({...base,protocol:'native-company-settings-review1-v1'}),review2=h.settings({...base,protocol:'native-company-settings-review2-v1',review1});
  let c={...base,protocol:'native-company-settings-prepare-v1',review1,review2};
  if(kind==='extra-command-field')c.approved=true;
  if(kind==='cross-company')c.companyId='foreign';
  if(kind==='cross-workspace')c.workspaceId='0'.repeat(64);
  if(kind==='unknown-review-page')c={...c,protocol:'native-company-settings-review-page-v1',chunkIndex:review2.review_chunks};
  reject(h,c);
 }finally{h.close();}
});
test('a later canonical definition name is not rolled back by older profile receipts',()=>{
 const h=settingsFixture();try{
  h.settings(h.prepare('profile',h.profile()));const manifest=copy(currentNativeDefinitionManifest(h.db,workspace));
  manifest.companies[0].nameEn='Later separately reviewed definition';manifest.companies[0].source={...manifest.companies[0].source,name_en:manifest.companies[0].nameEn};
  assert.equal(h.run(h.preview(manifest)).definitions_reconciled,true);
  assert.equal(currentNativeDefinitionManifest(h.db,workspace).companies[0].nameEn,'Later separately reviewed definition');assert82(h);
 }finally{h.close();}
});
