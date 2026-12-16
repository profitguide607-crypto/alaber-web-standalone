import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { currentNativeDefinitionManifest } from '../auth/native-definition-reconcile-storage';
import { policyConflict,policyMappingFields,validatePolicySource } from './native-company-policy-source';
const scope=(workspace:string,company:string)=>'native-company-policy-v1:'+workspace+':'+company;
const prefix='native-company-policy-receipt-';
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
export type PolicyEntry={workspace:string;company:string;owner:string;source:Record<string,unknown>;sourceHasHistory:boolean;receipt:Record<string,unknown>;previousHash:string};
function journal(db:DatabaseSync,workspace:string,company:string,pending?:string){
 let head='',latest:PolicyEntry|undefined;const ids=new Set<string>();
 const markers=db.prepare('SELECT * FROM native_definition_chunks WHERE workspace_id=? AND transfer_id LIKE ? ORDER BY rowid').all(workspace,prefix+'%');
 const relevant=new Set<string>();
 for(const row of db.prepare('SELECT idempotency_key,request_hash,response_json FROM idempotency_records WHERE scope=? ORDER BY rowid').iterate(scope(workspace,company))){
  if(typeof row.response_json!=='string')throw policyConflict();const e=JSON.parse(row.response_json) as PolicyEntry,r=e.receipt,operation=r?.operation_id;
  if(Object.keys(e).sort().join(',')!==['workspace','company','owner','source','sourceHasHistory','receipt','previousHash'].sort().join(',')||e.workspace!==workspace||e.company!==company||e.previousHash!==head||typeof e.sourceHasHistory!=='boolean'||typeof operation!=='string'||ids.has(operation)||operation!=='native-company-policy-'+row.request_hash||operation!==row.idempotency_key||r.protocol!=='native-company-policy-commit-v1'||r.workspace_id!==workspace||r.company_id!==company||r.owner_user_id!==e.owner||r.command_hash!==row.request_hash||r.source_payload_hash!==hash(JSON.stringify(e.source))||r.policy_reconciled!==true||r.authority_activated!==false||r.business_data_imported!==false||r.grants_permissions!==false)throw policyConflict();
  validatePolicySource(e.source,company);
  const audit=db.prepare("SELECT actor_user_id,entity_type,entity_id,metadata_json FROM audit_log WHERE id=? AND action='identity.native_company_policy_reconciliation'").get(operation);
  if(!audit||audit.actor_user_id!==e.owner||audit.entity_type!=='company_accounting_policy'||audit.entity_id!==company||audit.metadata_json!==JSON.stringify(r))throw policyConflict();
  const marker=markers.find(m=>m.transfer_id===prefix+row.request_hash);
  if(!marker||marker.owner_user_id!==e.owner||marker.identity_request_hash!==r.identity_request_hash||marker.manifest_hash!==r.source_payload_hash||marker.chunk_index!==0||marker.total_chunks!==1)throw policyConflict();
  const bytes=Buffer.from(marker.chunk_base64 as string,'base64');
  if(bytes.toString('base64')!==marker.chunk_base64||hash(bytes.toString('utf8'))!==marker.chunk_hash)throw policyConflict();
  const seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  if(seal.protocol!=='native-company-policy-seal-v1'||seal.company_id!==company||seal.operation_id!==operation||seal.entry_hash!==hash(row.response_json)||seal.previous_hash!==head)throw policyConflict();
  relevant.add(marker.transfer_id as string);ids.add(operation);latest=e;head=hash(row.response_json);
 }
 for(const marker of markers){const bytes=Buffer.from(marker.chunk_base64 as string,'base64'),seal=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));if(seal.company_id===company&&!relevant.has(marker.transfer_id as string))throw policyConflict();}
 const audits=db.prepare("SELECT id FROM audit_log WHERE action='identity.native_company_policy_reconciliation' AND entity_type='company_accounting_policy' AND entity_id=?").all(company);
 if(audits.some(a=>!ids.has(a.id as string)&&a.id!==pending))throw policyConflict();
 return {head,latest};
}
export const readPolicyJournal=(db:DatabaseSync,workspace:string,company:string)=>journal(db,workspace,company);
export function appendPolicyJournal(db:DatabaseSync,input:Omit<PolicyEntry,'previousHash'>){
 const operation=input.receipt.operation_id as string,command=input.receipt.command_hash as string;
 const previous=journal(db,input.workspace,input.company,operation),entry={...input,previousHash:previous.head},json=JSON.stringify(entry);
 db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(scope(input.workspace,input.company),operation,command,json);
 const marker=JSON.stringify({protocol:'native-company-policy-seal-v1',company_id:input.company,operation_id:operation,previous_hash:previous.head,entry_hash:hash(json)});
 db.prepare('INSERT INTO native_definition_chunks(workspace_id,transfer_id,owner_user_id,identity_request_hash,manifest_hash,chunk_index,total_chunks,chunk_hash,chunk_base64) VALUES(?,?,?,?,?,0,1,?,?)').run(input.workspace,prefix+command,input.owner,input.receipt.identity_request_hash as string,input.receipt.source_payload_hash as string,hash(marker),Buffer.from(marker).toString('base64'));
 journal(db,input.workspace,input.company);
}
/** Existing authenticated policy GET consumes these explicit mappings. Original
 * source revision/evidence is retained, not relabeled as a server/owner action. */
export function nativePolicyMappings(db:DatabaseSync,company:string,current:Record<string,unknown>){
 const sources=new Set<string>();
 // Markers, not mutable receipt rows, discover ownership and missing tails.
 for(const row of db.prepare('SELECT workspace_id,chunk_base64 FROM native_definition_chunks WHERE transfer_id LIKE ?').iterate(prefix+'%')){
  const marker=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(row.chunk_base64 as string,'base64')));
  if(marker.company_id===company)sources.add(row.workspace_id as string);
 }
 if(!sources.size)return {};
 if(sources.size!==1)throw policyConflict();
 const latest=journal(db,[...sources][0],company).latest;if(!latest)throw policyConflict();
 const target=latest.receipt.target_revision as number;
 if(!Number.isSafeInteger(current.revision)||(current.revision as number)<target)throw policyConflict();
 if(current.revision===target){
  for(const key of ['fiscal_starts_on','fiscal_ends_on','accounting_basis','inventory_method'])if(current[key]!==latest.source[key])throw policyConflict();
 }else{
  const audit=db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='accounting.policy.updated' AND entity_type='company_accounting_policy' AND entity_id=? ORDER BY rowid DESC LIMIT 1").get(company);
  const m=audit?JSON.parse(audit.metadata_json as string):null;
  if(!m||audit!.actor_user_id!==current.updated_by||m.before?.revision!==(current.revision as number)-1||m.after?.expectedRevision!==m.before.revision||m.after.fiscalStartsOn!==current.fiscal_starts_on||m.after.fiscalEndsOn!==current.fiscal_ends_on||m.after.accountingBasis!==current.accounting_basis||m.after.inventoryMethod!==current.inventory_method)throw policyConflict();
 }
 // A persisted source mapping is not usable after the live account or
 // functional currency drifts. Preserve the source; fail closed, never infer.
 const currency=db.prepare('SELECT functional_currency,is_active FROM companies WHERE id=?').get(company);
 const definitions=currentNativeDefinitionManifest(db,[...sources][0]);
 if(!currency||currency.is_active!==1||typeof currency.functional_currency!=='string'||definitions.companies.find((c:any)=>c.id===company)?.functionalCurrency!==currency.functional_currency)throw policyConflict();
 for(const key of ['inventory_variance_account_id','rounding_account_id','stock_adjustment_account_id']){
  const id=latest.source[key];if(id===undefined||id===null)continue;
  if(!db.prepare("SELECT 1 FROM accounts WHERE company_id=? AND id=? AND account_type='expense' AND normal_balance='debit' AND is_posting=1 AND is_active=1").get(company,id as string)||!db.prepare('SELECT 1 FROM account_currency_support WHERE company_id=? AND account_id=? AND currency=? AND is_active=1').get(company,id as string,currency.functional_currency))throw policyConflict();
 }
 return {...Object.fromEntries(policyMappingFields.filter(k=>latest.source[k]!==undefined).map(k=>[k,latest.source[k]])),native_source_revision:latest.source.revision,cost_mappings_configured:!!latest.source.inventory_variance_account_id&&!!latest.source.rounding_account_id&&!!latest.source.stock_adjustment_account_id};
}
