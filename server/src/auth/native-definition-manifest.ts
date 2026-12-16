import { BadRequestException } from '@nestjs/common';
import { validateNativeCostCenters,NativeCostCenter } from './native-cost-center-definitions';

export type NativeCompany={id:string;code:string;nameAr:string;nameEn:string;functionalCurrency:string|null;active:boolean;source:Record<string,unknown>};
export type NativeAccount={id:string;companyId:string;code:string;nameAr:string;nameEn:string;type:string;normalBalance:string;
 parentId:string|null;systemKey:string|null;posting:boolean;active:boolean;currencyMode:string;currencies:string[];source:Record<string,unknown>};
export type NativeWarehouse={id:string;companyId:string;code:string;nameAr:string;nameEn:string;inventoryAccountId:string;
 isDefault:boolean;storefrontEnabled:boolean;active:boolean;costCenterId:string|null;source:Record<string,unknown>};
export type NativeDefinitions={protocol:string;workspaceId:string;ownerId:string;identityRequestHash:string;
 companies:NativeCompany[];accounts:NativeAccount[];warehouses:NativeWarehouse[];costCenters?:NativeCostCenter[]};
const bad=()=>new BadRequestException('native_definition_manifest_invalid');
const obj=(v:unknown):v is Record<string,unknown> => !!v&&typeof v==='object'&&!Array.isArray(v);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,220}$/.test(v);
const text=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=240&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const bool=(v:unknown):v is boolean=>typeof v==='boolean';
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function keys(v:Record<string,unknown>,names:string[]){if(Object.keys(v).sort().join(',')!==names.sort().join(','))throw bad();}

/** Definition data only; original source payloads are retained in immutable
 * chunks. No balances, journals, transactions, grants or guessed system roles.
 */
export function validateNativeDefinitions(value:unknown,workspace:string,owner:string,identityHash:string) {
 if(!obj(value))throw bad();const v2=value.protocol==='native-definition-manifest-v2';
 keys(value,['protocol','workspaceId','ownerId','identityRequestHash','companies','accounts','warehouses',...(v2?['costCenters']:[])]);
 if((value.protocol!=='native-definition-manifest-v1'&&!v2)||value.workspaceId!==workspace||value.ownerId!==owner||
   value.identityRequestHash!==identityHash||!digest(identityHash)||!Array.isArray(value.companies)||!value.companies.length||
   !Array.isArray(value.accounts)||!Array.isArray(value.warehouses))throw bad();
 const companies=new Map<string,NativeCompany>(),codes=new Set<string>();
 for(const c of value.companies){
  if(!obj(c))throw bad();keys(c,['id','code','nameAr','nameEn','functionalCurrency','active','source']);
  if(!id(c.id)||!text(c.code)||!text(c.nameAr)||!text(c.nameEn)||!bool(c.active)||!obj(c.source)||
    (c.functionalCurrency!==null&&(typeof c.functionalCurrency!=='string'||!/^[A-Z]{3}$/.test(c.functionalCurrency)))||
    companies.has(c.id)||codes.has(c.code))throw bad();
  companies.set(c.id,c as NativeCompany);codes.add(c.code);
 }
 const accounts=new Map<string,NativeAccount>(),accountCodes=new Set<string>(),systemKeys=new Set<string>();
 for(const a of value.accounts){
  if(!obj(a))throw bad();keys(a,['id','companyId','code','nameAr','nameEn','type','normalBalance','parentId','systemKey','posting','active','currencyMode','currencies','source']);
  if(!id(a.id)||!id(a.companyId)||!companies.has(a.companyId)||!text(a.code)||!text(a.nameAr)||!text(a.nameEn)||
    !['asset','liability','equity','revenue','expense'].includes(a.type as string)||!['debit','credit'].includes(a.normalBalance as string)||
    !bool(a.posting)||!bool(a.active)||!obj(a.source)||(a.parentId!==null&&!id(a.parentId))||
    (a.systemKey!==null&&!text(a.systemKey))||!['single','multi'].includes(a.currencyMode as string)||
    !Array.isArray(a.currencies)||a.currencies.some(c=>typeof c!=='string'||!/^[A-Z]{3}$/.test(c))||
    new Set(a.currencies).size!==a.currencies.length||accounts.has(a.id))throw bad();
  const code=a.companyId+'\0'+a.code,key=a.companyId+'\0'+a.systemKey;
  if(accountCodes.has(code)||(a.systemKey!==null&&systemKeys.has(key)))throw bad();
  accounts.set(a.id,a as NativeAccount);accountCodes.add(code);if(a.systemKey!==null)systemKeys.add(key);
 }
 // Iterative topological order: handles a large chart without recursive stack
 // overflow. Reject self/cross-company/leaf parents and cycles before any write.
 const children=new Map<string,NativeAccount[]>(),ordered:NativeAccount[]=[];
 for(const a of accounts.values()){
  if(a.parentId===null){ordered.push(a);continue;}
  const p=accounts.get(a.parentId);
  if(!p||p.companyId!==a.companyId||p.posting||p.id===a.id||p.type!==a.type)throw bad();
  const list=children.get(p.id)??[];list.push(a);children.set(p.id,list);
 }
 for(let index=0;index<ordered.length;index++)for(const child of children.get(ordered[index].id)??[])ordered.push(child);
 if(ordered.length!==accounts.size)throw bad();
 const orderedCostCenters=v2?validateNativeCostCenters(value.costCenters,new Set(companies.keys())):[];
 const centers=new Map(orderedCostCenters.map(c=>[c.id,c]));
 const warehouses=new Set<string>(),warehouseCodes=new Set<string>(),defaults=new Set<string>();
 for(const w of value.warehouses){
  if(!obj(w))throw bad();keys(w,['id','companyId','code','nameAr','nameEn','inventoryAccountId','isDefault','storefrontEnabled','active','costCenterId','source']);
  if(!id(w.id)||!id(w.companyId)||!companies.has(w.companyId)||!text(w.code)||!text(w.nameAr)||!text(w.nameEn)||
    !id(w.inventoryAccountId)||!bool(w.isDefault)||!bool(w.storefrontEnabled)||!bool(w.active)||!obj(w.source)||
    (w.costCenterId!==null&&!id(w.costCenterId))||warehouses.has(w.id)||warehouseCodes.has(w.companyId+'\0'+w.code)||
    (w.isDefault&&defaults.has(w.companyId)))throw bad();
  if(v2&&w.costCenterId!==null){const c=centers.get(w.costCenterId as string);
   if(!c||c.companyId!==w.companyId||c.type!=='branch'||!c.active)throw bad();}
  const account=accounts.get(w.inventoryAccountId);
  if(!account||account.companyId!==w.companyId||!account.posting||account.type!=='asset'||(w.active&&!account.active))throw bad();
  warehouses.add(w.id);warehouseCodes.add(w.companyId+'\0'+w.code);if(w.isDefault)defaults.add(w.companyId);
 }
 return {manifest:value as NativeDefinitions,orderedAccounts:ordered,orderedCostCenters};
}
