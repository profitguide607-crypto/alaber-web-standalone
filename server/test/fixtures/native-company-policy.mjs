import { randomBytes } from 'node:crypto';
import { definitionJournalFixture,copy,noBusiness,snapshot,workspace } from './native-definition-journal.mjs';
import { reconcileNativeCompanyPolicy } from '../../dist/accounting/native-company-policy-reconcile.js';
export { noBusiness,snapshot,workspace,copy };
export function policyFixture(){
 const h=definitionJournalFixture(),next=copy(h.manifest),company=next.companies[0].id;
 const keys=['inventory_variance_account_id','rounding_account_id','stock_adjustment_account_id'],roles=['inventory_variance','rounding','stock_adjustment'];
 for(let i=0;i<3;i++)next.accounts.push({...copy(next.accounts[1]),id:company+':cost-'+i,code:String(5351+i),nameAr:'حساب تكلفة محايد '+i,nameEn:'Neutral dedicated cost '+i,type:'expense',normalBalance:'debit',parentId:null,systemKey:null,posting:true,active:true,source:{role:roles[i]}});
 h.run(h.preview(next));h.manifest=next;
 const source={id:company,_company:company,company_id:company,local_only:true,revision:7,fiscal_starts_on:'2026-01-01',fiscal_ends_on:'2026-12-31',accounting_basis:'accrual',inventory_method:'weighted_average',...Object.fromEntries(keys.map((key,i)=>[key,company+':cost-'+i])),cost_mapping_revision:3,cost_mappings_approved_by:'definition-owner',cost_mappings_reason:'Explicit original cost configuration',cost_mappings_approved_at:'2026-01-01T00:00:00.000Z'};
 const run=c=>reconcileNativeCompanyPolicy(h.db,c,workspace,h.secret);
 const command=()=>({protocol:'native-company-policy-review1-v1',workspaceId:workspace,ownerId:'definition-owner',identity:h.identity,identityRequestHash:h.identity.requestHash,companyId:company,source:copy(source),sourceHasHistory:false,challenge:randomBytes(32).toString('hex')});
 const review=c=>{const review1=run(c),second={...c,protocol:'native-company-policy-review2-v1',review1},review2=run(second),base={...c,review1,review2};
  const pages=[];for(let i=0;i<review2.review_chunks;i++)pages.push(run({...base,protocol:'native-company-policy-review-page-v1',chunkIndex:i}));
  return {...base,protocol:'native-company-policy-prepare-v1',pages};};
 const prepared=c=>{const {pages,...base}=review(c),preflight=run(base);return {...base,protocol:'native-company-policy-commit-v1',preflight,approved:true};};
 return {...h,company,source,policy:run,command,review,prepared};
}
