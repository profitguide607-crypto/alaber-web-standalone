import type { DatabaseSync } from 'node:sqlite';
import { ConflictException } from '@nestjs/common';
export const definitionConflict=()=>new ConflictException('native_definition_reconciliation_requires_review');
export type DefinitionRow=Record<string,unknown>;
export const definitionKinds=['companies','accounts','costCenters','warehouses'] as const;
export type DefinitionKind=typeof definitionKinds[number];
export const definitionMapping={
 companies:{table:'companies',fields:{id:'id',code:'code',nameAr:'name_ar',nameEn:'name_en',functionalCurrency:'functional_currency',active:'is_active'}},
 accounts:{table:'accounts',fields:{id:'id',companyId:'company_id',code:'code',nameAr:'name_ar',nameEn:'name_en',type:'account_type',normalBalance:'normal_balance',parentId:'parent_account_id',systemKey:'system_key',posting:'is_posting',active:'is_active',currencyMode:'currency_mode'}},
 costCenters:{table:'cost_centers',fields:{id:'id',companyId:'company_id',code:'code',nameAr:'name_ar',nameEn:'name_en',type:'center_type',parentId:'parent_id',active:'is_active',createdBy:'created_by'}},
 warehouses:{table:'warehouses',fields:{id:'id',companyId:'company_id',code:'code',nameAr:'name_ar',nameEn:'name_en',inventoryAccountId:'inventory_account_id',isDefault:'is_default',storefrontEnabled:'storefront_enabled',active:'is_active',costCenterId:'cost_center_id'}}
};
export function mappedDefinition(kind:DefinitionKind,row:DefinitionRow){
 return Object.fromEntries(Object.entries(definitionMapping[kind].fields).map(([key,column])=>[column,typeof row[key]==='boolean'?Number(row[key]):row[key]])) as Record<string,string|number|null>;
}
export function definitionCurrencies(db:DatabaseSync,id:string){return db.prepare('SELECT company_id,currency,is_active FROM account_currency_support WHERE account_id=? ORDER BY currency').all(id);}
export function applyDefinitionChanges(db:DatabaseSync,changes:Array<{kind:DefinitionKind;next:DefinitionRow;previous:DefinitionRow|null;currencies:string[]}>){
 for(const c of changes){
  const mapped=mappedDefinition(c.kind,c.next),table=definitionMapping[c.kind].table;
  if(!c.previous){
   const columns=Object.keys(mapped);db.prepare(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map(()=>'?').join(',')})`).run(...Object.values(mapped));
  }else{
   db.prepare(`UPDATE ${table} SET name_ar=?,name_en=? WHERE id=?`).run(c.next.nameAr as string,c.next.nameEn as string,c.next.id as string);
   if(c.kind==='warehouses'&&c.previous.costCenterId!==c.next.costCenterId)db.prepare('UPDATE warehouses SET cost_center_id=? WHERE id=?').run(c.next.costCenterId as string,c.next.id as string);
  }
  if(c.kind==='accounts')for(const currency of c.currencies)db.prepare('INSERT INTO account_currency_support(account_id,company_id,currency) VALUES(?,?,?)').run(c.next.id as string,c.next.companyId as string,currency);
 }
}
