import { randomBytes,createHash } from 'node:crypto';
import { definitionJournalFixture,copy,noBusiness,snapshot,workspace } from './native-definition-journal.mjs';
import { reconcileNativeCompanySettings } from '../../dist/accounting/native-company-settings-reconcile.js';
export {copy,noBusiness,snapshot,workspace};
export function settingsFixture(){
 const h=definitionJournalFixture(),next=copy(h.manifest),company=next.companies[0].id,owner='definition-owner';
 const account={...copy(next.accounts[1]),id:company+':tax-output',code:'2400',nameAr:'ضريبة مخرجات محايدة',nameEn:'Neutral output tax',type:'liability',normalBalance:'credit',parentId:null,source:{role:'tax_sales'}};next.accounts.push(account);h.run(h.preview(next));h.manifest=next;
 const profile=()=>({protocol:'native-company-profile-source-v1',companyId:company,company:{id:company,code:next.companies[0].code,name_ar:'شركة محايدة',name_en:'Explicit original company',functional_currency:'YER',is_active:1,local_only:true,address_line:'Original address',city:'Sanaa',country_code:'ye'},profile:null});
 const tax=(approved=true)=>{
  const head={id:company,_company:company,revision:2,enabled:true,display_mode:'summary',price_mode:'exclusive',rounding_mode:'half_up',rounding_scope:'line',taxTypes:['vat'],taxTreatments:['standard'],jurisdiction_code:'YE',document_scope:{sales:true,purchases:false,payments:false,income:false},effective_from:'2024-01-01',updated_by:owner,immutable:true};
  const version={...head,id:company+':2'},id=company+':STD:2024-01-01';
  const draft={id,_company:company,code:'STD',name_ar:'ضريبة محايدة',name_en:'Neutral source VAT',tax_type:'vat',treatment:'standard',scope:'sales',base:'net',rate_bps:500,ratePercent:5,effective_from:'2024-01-01',effective_to:null,output_account_id:account.id,source_reference:'Original legal reference',approval_status:'draft',created_by:owner};
  const rule=approved?{...draft,approval_status:'approved',approved_by:owner,approval_reason:'Original explicit legal approval',immutable:true}:draft;
  const audit=(action,resource,data,at)=>({id:action+':'+resource,_company:company,actor_id:owner,action,resource_id:resource,data,at});
  const audits=[audit('tax.sales.settings',version.id,head,'2023-12-01T00:00:00.000Z'),audit('tax.sales.draft',id,draft,'2023-12-01T00:00:00.000Z')];
  if(approved)audits.push(audit('tax.sales.approved',id,{reason:rule.approval_reason,before:draft},'2023-12-02T00:00:00.000Z'));
  return {protocol:'native-company-tax-source-v1',companyId:company,head:approved?head:{...head,enabled:false},versions:approved?[version]:[{...version,enabled:false}],rules:[rule],audits:approved?audits:audits.map(a=>a.action==='tax.sales.settings'?{...a,data:{...head,enabled:false}}:a)};
 };
 const run=c=>reconcileNativeCompanySettings(h.db,c,workspace,h.secret);
 const stage=(kind,source,json=JSON.stringify(source))=>{const bytes=Buffer.from(json),sourceHash=createHash('sha256').update(bytes).digest('hex'),totalChunks=Math.ceil(bytes.length/65536),base={workspaceId:workspace,companyId:company,ownerId:owner,identity:h.identity,identityRequestHash:h.identity.requestHash,kind,transferId:`native-company-settings-${kind}-${sourceHash}`,sourceHash,totalChunks};
  for(let i=0;i<totalChunks;i++){const b=bytes.subarray(i*65536,Math.min(bytes.length,(i+1)*65536));run({...base,protocol:'native-company-settings-chunk-v1',chunkIndex:i,chunkHash:createHash('sha256').update(b).digest('hex'),chunkBase64:b.toString('base64')});}return base;};
 const prepare=(kind,source,json)=>{const base={...stage(kind,source,json),challenge:randomBytes(32).toString('hex')},review1=run({...base,protocol:'native-company-settings-review1-v1'}),review2=run({...base,protocol:'native-company-settings-review2-v1',review1});
  for(let i=0;i<review2.review_chunks;i++)run({...base,protocol:'native-company-settings-review-page-v1',review1,review2,chunkIndex:i});
  const preflight=run({...base,protocol:'native-company-settings-prepare-v1',review1,review2});return {...base,protocol:'native-company-settings-commit-v1',review1,review2,preflight,approved:true};};
 return {...h,company,owner,account,profile,tax,settings:run,stage,prepare};
}
