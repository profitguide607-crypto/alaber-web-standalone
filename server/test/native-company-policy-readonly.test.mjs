import test from 'node:test';
import assert from 'node:assert/strict';
import { policyFixture,copy,snapshot,noBusiness,workspace } from './fixtures/native-company-policy.mjs';
import { nativePolicyMappings,readPolicyJournal } from '../dist/accounting/native-company-policy-journal.js';
import { CompanyPolicyService } from '../dist/accounting/company-policy.controller.js';
const current=h=>h.db.prepare('SELECT * FROM company_accounting_policies WHERE company_id=?').get(h.company);
const journalScope=h=>'native-company-policy-v1:'+workspace+':'+h.company;
function rejected(h,c){const before=snapshot(h.db);assert.throws(()=>h.policy(c));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);}

test('two technical checks, full bounded review and preflight are read-only; one owner commit persists fiscal source and dedicated mappings atomically on 082',()=>{
 const h=policyFixture();try{const before=snapshot(h.db),c=h.command(),ready=h.prepared(c);assert.deepEqual(snapshot(h.db),before);assert.equal(ready.preflight.human_approval_recorded,false);assert.equal(ready.preflight.owner_confirmations_required,1);
  const receipt=h.policy(ready);assert.equal(receipt.policy_reconciled,true);assert.equal(receipt.source_revision,7);assert.equal(receipt.target_revision,1);assert.equal(receipt.mappings_configured,true);assert.equal(receipt.authority_activated,false);
  assert.equal(current(h).revision,1);const mapping=nativePolicyMappings(h.db,h.company,current(h));for(const k of ['inventory_variance_account_id','rounding_account_id','stock_adjustment_account_id','cost_mapping_revision','cost_mappings_approved_by','cost_mappings_reason','cost_mappings_approved_at'])assert.deepEqual(mapping[k],c.source[k]);
  assert.equal(readPolicyJournal(h.db,workspace,h.company).latest.source.revision,7);assert.equal(h.db.prepare('SELECT count(*) n FROM schema_migrations').get().n,84);assert.ok(h.db.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get());noBusiness(h.db);rejected(h,ready);
 }finally{h.close();}
});
for(const kind of ['unknown-field','wrong-workspace','foreign-company','foreign-owner','changed-credential','unsupported-basis','unsupported-inventory','invalid-date','not-twelve-months','revision-zero','duplicate-account','foreign-account','wrong-role','wrong-type','nonposting','inactive-account','wrong-currency','unknown-approval-actor','short-reason','invalid-timestamp','oversized-source','source-company','false-local','invalid-history-type'])test(`source review refuses ${kind} without any policy/audit/receipt writes`,()=>{
 const h=policyFixture();try{const c=h.command();
  if(kind==='unknown-field')c.unreviewed=true;if(kind==='wrong-workspace')c.workspaceId='0'.repeat(64);if(kind==='foreign-company')c.companyId='foreign';if(kind==='foreign-owner')c.ownerId='foreign';if(kind==='changed-credential')h.db.prepare("UPDATE users SET password_hash='changed' WHERE id='definition-owner'").run();
  if(kind==='unsupported-basis')c.source.accounting_basis='cash';if(kind==='unsupported-inventory')c.source.inventory_method='fifo';if(kind==='invalid-date')c.source.fiscal_starts_on='2026-02-30';if(kind==='not-twelve-months')c.source.fiscal_ends_on='2026-11-30';if(kind==='revision-zero')c.source.revision=0;
  if(kind==='duplicate-account')c.source.rounding_account_id=c.source.inventory_variance_account_id;if(kind==='foreign-account')c.source.rounding_account_id='foreign:rounding';if(kind==='wrong-role')c.source.rounding_account_id=c.source.stock_adjustment_account_id,c.source.stock_adjustment_account_id=null;
  if(kind==='wrong-type')h.db.prepare("UPDATE accounts SET account_type='asset' WHERE id=?").run(c.source.rounding_account_id);if(kind==='nonposting')h.db.prepare('UPDATE accounts SET is_posting=0 WHERE id=?').run(c.source.rounding_account_id);if(kind==='inactive-account')h.db.prepare('UPDATE accounts SET is_active=0 WHERE id=?').run(c.source.rounding_account_id);if(kind==='wrong-currency')h.db.prepare("UPDATE account_currency_support SET is_active=0 WHERE account_id=? AND currency='YER'").run(c.source.rounding_account_id);
  if(kind==='unknown-approval-actor')c.source.cost_mappings_approved_by='unproved-actor';if(kind==='short-reason')c.source.cost_mappings_reason='short';if(kind==='invalid-timestamp')c.source.cost_mappings_approved_at='not-a-date';if(kind==='oversized-source')c.source.cost_mappings_reason='x'.repeat(20000);if(kind==='source-company')c.source.company_id='other-company';if(kind==='false-local')c.source.local_only=false;if(kind==='invalid-history-type')c.sourceHasHistory='false';rejected(h,c);
 }finally{h.close();}
});
for(const kind of ['forged-first','missing-first','forged-second','missing-page','forged-preflight','missing-preflight','expired','wrong-approved','target-changed','owner-suspended','changed-source'])test(`final consent refuses ${kind} without changing existing canonical state`,()=>{
 const h=policyFixture();try{const c=h.prepared(h.command());
  if(kind==='forged-first')c.review1.proof='0'.repeat(64);if(kind==='missing-first')delete c.review1;if(kind==='forged-second')c.review2.proof='0'.repeat(64);if(kind==='missing-page'){const fresh=h.command(),first=h.policy(fresh);const second=h.policy({...fresh,protocol:'native-company-policy-review2-v1',review1:first});rejected(h,{...fresh,protocol:'native-company-policy-prepare-v1',review1:first,review2:second});return;}
  if(kind==='forged-preflight')c.preflight.proof='0'.repeat(64);if(kind==='missing-preflight')delete c.preflight;if(kind==='expired')c.review1.expires_at=Date.now()-1;if(kind==='wrong-approved')c.approved=false;if(kind==='target-changed')h.db.prepare("UPDATE accounts SET name_en='New target label' WHERE id=?").run(c.source.rounding_account_id);if(kind==='owner-suspended')h.db.prepare("UPDATE users SET status='suspended' WHERE id='definition-owner'").run();if(kind==='changed-source')c.source.revision++;rejected(h,c);
 }finally{h.close();}
});
for(const kind of ['audit','receipt','seal','policy-insert'])test(`${kind} failure rolls fiscal policy, audit, immutable seal and receipt back together`,()=>{
 const h=policyFixture();try{const c=h.prepared(h.command());
  if(kind==='audit')h.db.exec("CREATE TEMP TRIGGER fail_policy_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.native_company_policy_reconciliation' BEGIN SELECT RAISE(ABORT,'audit failure'); END");
  if(kind==='receipt')h.db.exec("CREATE TEMP TRIGGER fail_policy_receipt BEFORE INSERT ON idempotency_records WHEN NEW.scope LIKE 'native-company-policy-v1:%' BEGIN SELECT RAISE(ABORT,'receipt failure'); END");
  if(kind==='seal')h.db.exec("CREATE TEMP TRIGGER fail_policy_seal BEFORE INSERT ON native_definition_chunks WHEN NEW.transfer_id LIKE 'native-company-policy-receipt-%' BEGIN SELECT RAISE(ABORT,'seal failure'); END");
  if(kind==='policy-insert')h.db.exec("CREATE TEMP TRIGGER fail_policy_insert BEFORE INSERT ON company_accounting_policies BEGIN SELECT RAISE(ABORT,'policy failure'); END");rejected(h,c);
 }finally{h.close();}
});
for(const kind of ['fiscal','source-revision','mapping-evidence','source-payload','remove-receipt','remove-audit','rewrite-both','remove-both'])test(`immutable policy journal rejects ${kind} drift without hiding a missing source`,()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));const row=h.db.prepare('SELECT * FROM idempotency_records WHERE scope=?').get(journalScope(h)),e=JSON.parse(row.response_json);
  if(kind==='fiscal')h.db.prepare("UPDATE company_accounting_policies SET fiscal_starts_on='2025-01-01' WHERE company_id=?").run(h.company);
  if(kind==='source-revision')e.source.revision++;
  if(kind==='mapping-evidence')e.source.cost_mappings_approved_by='other';
  if(kind==='source-payload')e.source.rounding_account_id=null;
  if(['source-revision','mapping-evidence','source-payload'].includes(kind))h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(JSON.stringify(e),journalScope(h));
  if(kind==='remove-receipt'||kind==='remove-both')h.db.prepare('DELETE FROM idempotency_records WHERE scope=?').run(journalScope(h));
  if(kind==='remove-audit'||kind==='remove-both')h.db.prepare('DELETE FROM audit_log WHERE id=?').run(e.receipt.operation_id);
  if(kind==='rewrite-both'){e.previousHash='rewritten';h.db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=?').run(JSON.stringify(e),journalScope(h));h.db.prepare('UPDATE audit_log SET metadata_json=? WHERE id=?').run(JSON.stringify(e.receipt),e.receipt.operation_id);}
  const before=snapshot(h.db);assert.throws(()=>nativePolicyMappings(h.db,h.company,current(h)));assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);
 }finally{h.close();}
});
test('nonempty target revision is not overwritten with the source revision; actual owner-confirmed reconciliation increments canonical revision',()=>{
 const h=policyFixture();try{h.db.prepare("INSERT INTO company_accounting_policies VALUES(?,'2025-01-01','2025-12-31','accrual','weighted_average',12,'definition-owner','2025-01-01T00:00:00Z')").run(h.company);const r=h.policy(h.prepared(h.command()));assert.equal(r.target_revision,13);assert.equal(r.source_revision,7);assert.equal(current(h).revision,13);noBusiness(h.db);}finally{h.close();}
});
test('used source anchor cannot be changed on a nonempty target; this is checked without creating any journal transaction',()=>{
 const h=policyFixture();try{h.db.prepare("INSERT INTO company_accounting_policies VALUES(?,'2025-01-01','2025-12-31','accrual','weighted_average',12,'definition-owner','2025-01-01T00:00:00Z')").run(h.company);const c=h.command();c.sourceHasHistory=true;const first=h.policy(c);rejected(h,{...c,protocol:'native-company-policy-review2-v1',review1:first});}finally{h.close();}
});
test('leap-year anniversary uses the existing clamped twelve-month fiscal contract',()=>{
 const h=policyFixture();try{const c=h.command();c.source.fiscal_starts_on='2024-02-29';c.source.fiscal_ends_on='2025-02-27';assert.equal(h.policy(h.prepared(c)).policy_reconciled,true);}finally{h.close();}
});
test('missing or partial mappings are preserved explicitly, never synthesized or reported as fully configured',()=>{
 const h=policyFixture();try{const c=h.command();c.source.rounding_account_id=null;c.source.stock_adjustment_account_id=null;const r=h.policy(h.prepared(c));assert.equal(r.mappings_configured,false);assert.equal(nativePolicyMappings(h.db,h.company,current(h)).rounding_account_id,null);}finally{h.close();}
});
test('consumer keeps source mapping evidence across an ordinary audited fiscal PATCH, while refusing an unaudited remapping',()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));const calls=[],accounting={assertCompanyPermission:(...args)=>calls.push(args),audit:(user,action,type,id,value)=>h.db.prepare('INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)').run('ordinary-fiscal-audit',user,action,type,id,JSON.stringify(value))};
  const service=new CompanyPolicyService({database:h.db},accounting),before=service.get('definition-owner',h.company);
  assert.equal(before.rounding_account_id,h.source.rounding_account_id);const body={fiscalStartsOn:'2027-01-01',fiscalEndsOn:'2027-12-31',accountingBasis:'accrual',inventoryMethod:'weighted_average',expectedRevision:1};const result=service.update('definition-owner',h.company,body);assert.equal(result.revision,2);assert.equal(result.rounding_account_id,h.source.rounding_account_id);assert.ok(calls.some(c=>c[2]==='companies:manage'));assert.ok(calls.some(c=>c[2]==='accounting:write'));
  const saved=snapshot(h.db);assert.throws(()=>service.update('definition-owner',h.company,{...body,expectedRevision:2,rounding_account_id:h.source.stock_adjustment_account_id}));assert.deepEqual(snapshot(h.db),saved);noBusiness(h.db);
 }finally{h.close();}
});
test('a later approved source revision changes policy without replacing old receipt, and a stale source revision cannot overwrite it',()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));const old=h.db.prepare('SELECT response_json FROM idempotency_records WHERE scope=?').get(journalScope(h)).response_json;const next=h.command();next.source.revision++;next.source.fiscal_starts_on='2027-01-01';next.source.fiscal_ends_on='2027-12-31';h.policy(h.prepared(next));assert.equal(current(h).revision,2);assert.equal(h.db.prepare('SELECT response_json FROM idempotency_records WHERE scope=? ORDER BY rowid LIMIT 1').get(journalScope(h)).response_json,old);const stale=h.command(),first=h.policy(stale);rejected(h,{...stale,protocol:'native-company-policy-review2-v1',review1:first});}finally{h.close();}
});

test('bounded review uses multiple UTF-8 pages and pages cannot be skipped before one-owner preflight',()=>{
 const h=policyFixture();try{const c=h.command();c.source.cost_mappings_reason='م'.repeat(1000);h.policy(h.prepared(c));const next=h.command();next.source.revision=8;next.source.cost_mapping_revision=4;next.source.cost_mappings_reason='ن'.repeat(1000);const first=h.policy(next),second=h.policy({...next,protocol:'native-company-policy-review2-v1',review1:first}),base={...next,review1:first,review2:second};assert.ok(second.review_chunks>1);rejected(h,{...base,protocol:'native-company-policy-review-page-v1',chunkIndex:1});rejected(h,{...base,protocol:'native-company-policy-prepare-v1'});for(let i=0;i<second.review_chunks;i++){const page=h.policy({...base,protocol:'native-company-policy-review-page-v1',chunkIndex:i});assert.ok(Buffer.byteLength(JSON.stringify(page))<=8192);assert.ok(Buffer.from(page.chunk_base64,'base64').length<=4096);}const preflight=h.policy({...base,protocol:'native-company-policy-prepare-v1'});assert.equal(h.policy({...base,protocol:'native-company-policy-commit-v1',preflight,approved:true}).target_revision,2);}finally{h.close();}
});
for(const kind of ['inactive','company-currency','account-currency','nonposting'])test(`policy consumer refuses ${kind} drift after import rather than reporting a usable inferred mapping`,()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));if(kind==='inactive')h.db.prepare('UPDATE accounts SET is_active=0 WHERE id=?').run(h.source.rounding_account_id);if(kind==='company-currency')h.db.prepare("UPDATE companies SET functional_currency='USD' WHERE id=?").run(h.company);if(kind==='account-currency')h.db.prepare("UPDATE account_currency_support SET is_active=0 WHERE account_id=? AND currency='YER'").run(h.source.rounding_account_id);if(kind==='nonposting')h.db.prepare('UPDATE accounts SET is_posting=0 WHERE id=?').run(h.source.rounding_account_id);const before=snapshot(h.db);assert.throws(()=>nativePolicyMappings(h.db,h.company,current(h)));assert.deepEqual(snapshot(h.db),before);}finally{h.close();}
});
for(const kind of ['impossible-day','invalid-clock'])test(`original mapping approval refuses ${kind} instead of silently normalizing it`,()=>{
 const h=policyFixture();try{const c=h.command();c.source.cost_mappings_approved_at=kind==='impossible-day'?'2026-02-30T00:00:00Z':'2026-01-01T24:00:00Z';rejected(h,c);}finally{h.close();}
});
test('an unchanged policy cannot be force committed as a new owner approval',()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));const c=h.command(),review1=h.policy(c);rejected(h,{...c,protocol:'native-company-policy-review2-v1',review1});}finally{h.close();}
});
test('an unconfigured original policy remains explicitly unconfigured, without fabricated mapping approvals',()=>{
 const h=policyFixture();try{const c=h.command();for(const key of ['inventory_variance_account_id','rounding_account_id','stock_adjustment_account_id','cost_mapping_revision','cost_mappings_approved_by','cost_mappings_reason','cost_mappings_approved_at'])delete c.source[key];const result=h.policy(h.prepared(c));assert.equal(result.mappings_configured,false);const mapped=nativePolicyMappings(h.db,h.company,current(h));assert.equal(mapped.cost_mappings_approved_by,undefined);assert.equal(mapped.cost_mappings_configured,false);}finally{h.close();}
});

test('ordinary fiscal-only PATCH with explicit null unconfigured mappings remains compatible and cannot create cost mappings',()=>{
 const h=policyFixture();try{const accounting={assertCompanyPermission:()=>{},audit:(user,action,type,id,value)=>h.db.prepare('INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json) VALUES(?,?,?,?,?,?)').run('fiscal-only-audit',user,action,type,id,JSON.stringify(value))},service=new CompanyPolicyService({database:h.db},accounting);const row=service.update('definition-owner',h.company,{fiscalStartsOn:'2026-01-01',fiscalEndsOn:'2026-12-31',accountingBasis:'accrual',inventoryMethod:'weighted_average',expectedRevision:0,inventory_variance_account_id:null,rounding_account_id:null,stock_adjustment_account_id:null});assert.equal(row.revision,1);assert.equal(row.rounding_account_id,undefined);assert.equal(readPolicyJournal(h.db,workspace,h.company).latest,undefined);noBusiness(h.db);}finally{h.close();}
});
test('consumer checks authorization before reading or exposing any native source mappings',()=>{
 const h=policyFixture();try{h.policy(h.prepared(h.command()));const service=new CompanyPolicyService({database:h.db},{assertCompanyPermission:()=>{throw new Error('permission denied');}}),before=snapshot(h.db);assert.throws(()=>service.get('foreign-user',h.company),/permission denied/);assert.deepEqual(snapshot(h.db),before);noBusiness(h.db);}finally{h.close();}
});

test('original multiline reason is preserved byte-for-byte without rewriting its approval evidence',()=>{
 const h=policyFixture();try{const c=h.command();c.source.cost_mappings_reason='Original decision line one\nOriginal justification line two';h.policy(h.prepared(c));assert.equal(nativePolicyMappings(h.db,h.company,current(h)).cost_mappings_reason,c.source.cost_mappings_reason);}finally{h.close();}
});
test('neutral initialization origin remains explicitly a system source record, never a fabricated human approval',()=>{
 const h=policyFixture();try{const c=h.command();c.source.cost_mappings_approved_by='system:neutral_defaults_v1';c.source.defaults_origin='neutral_company_defaults_v1';const ready=h.prepared(c);assert.equal(ready.preflight.human_approval_recorded,false);h.policy(ready);const policy=nativePolicyMappings(h.db,h.company,current(h));assert.equal(policy.cost_mappings_approved_by,'system:neutral_defaults_v1');assert.equal(policy.defaults_origin,'neutral_company_defaults_v1');}finally{h.close();}
});
