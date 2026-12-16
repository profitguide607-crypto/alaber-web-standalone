import type { DatabaseSync } from 'node:sqlite';
import { nativePlanHash } from '../auth/native-permission-plan';
import { nativePolicyMappings,readPolicyJournal } from './native-company-policy-journal';
import { policyConflict,policyMappingFields,reviewPolicySource,type PolicyCommand } from './native-company-policy-source';
const fiscal=['fiscal_starts_on','fiscal_ends_on','accounting_basis','inventory_method'];
export function reviewPolicyTarget(db:DatabaseSync,c:PolicyCommand){
 const source=reviewPolicySource(db,c),current=db.prepare('SELECT * FROM company_accounting_policies WHERE company_id=?').get(c.companyId);
 const old:Record<string,unknown>|null=current?{...current,...nativePolicyMappings(db,c.companyId,current)}:null;
 const journal=readPolicyJournal(db,c.workspaceId,c.companyId),last=journal.latest;
 if(last){
  if(!current)throw policyConflict();
  if((c.source.revision as number)<(last.source.revision as number))throw policyConflict();
  if(c.source.revision===last.source.revision&&nativePlanHash(c.source)!==nativePlanHash(last.source))throw policyConflict();
  if(old&&(old.revision as number)>(last.receipt.target_revision as number)&&(c.source.revision as number)<=(last.source.revision as number))throw policyConflict();
  const oldRevision=last.source.cost_mapping_revision??0,nextRevision=c.source.cost_mapping_revision??0;
  if((nextRevision as number)<(oldRevision as number))throw policyConflict();
  const keys=policyMappingFields.filter(k=>k!=='defaults_origin');
  if(nextRevision===oldRevision&&keys.some(k=>nativePlanHash(c.source[k]??null)!==nativePlanHash(last.source[k]??null)))throw policyConflict();
 }
 const used=!!db.prepare("SELECT 1 FROM journal_entries WHERE company_id=? AND status='posted' UNION ALL SELECT 1 FROM fiscal_periods WHERE company_id=? AND status='closed' LIMIT 1").get(c.companyId,c.companyId);
 if(old&&(used||c.sourceHasHistory)&&(old.fiscal_starts_on!==c.source.fiscal_starts_on||old.fiscal_ends_on!==c.source.fiscal_ends_on))throw policyConflict();
 const before:Record<string,unknown>=Object.fromEntries([...fiscal,...policyMappingFields].map(k=>[k,old?.[k]??null]));
 const after:Record<string,unknown>=Object.fromEntries([...fiscal,...policyMappingFields].map(k=>[k,c.source[k]??null]));
 before.source_revision=last?.source.revision??null;after.source_revision=c.source.revision;
 const deltas=Object.keys(after).filter(k=>nativePlanHash(before[k])!==nativePlanHash(after[k])).map(field=>({company_id:c.companyId,field,before:before[field],after:after[field]}));
 const targetRevision=Number(current?.revision??0);
 return {...source,reviewer:'native-company-policy-canonical-target-and-history-v1',deltas,current:current??null,targetRevision,targetHash:nativePlanHash({current:current??null,mappings:old,journalHead:journal.head,accounts:source.accounts,sourceHash:source.sourceHash,used,sourceHistory:c.sourceHasHistory})};
}
export function applyPolicyTarget(db:DatabaseSync,c:PolicyCommand,revision:number){
 if(revision===0){
  db.prepare("INSERT INTO company_accounting_policies(company_id,fiscal_starts_on,fiscal_ends_on,accounting_basis,inventory_method,revision,updated_by) VALUES(?,?,?,'accrual','weighted_average',1,?)").run(c.companyId,c.source.fiscal_starts_on as string,c.source.fiscal_ends_on as string,c.ownerId);
 }else{
  const result=db.prepare("UPDATE company_accounting_policies SET fiscal_starts_on=?,fiscal_ends_on=?,accounting_basis='accrual',inventory_method='weighted_average',revision=revision+1,updated_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE company_id=? AND revision=?").run(c.source.fiscal_starts_on as string,c.source.fiscal_ends_on as string,c.ownerId,c.companyId,revision);
  if(result.changes!==1)throw policyConflict();
 }
}
