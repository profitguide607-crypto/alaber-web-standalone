import { BadRequestException } from '@nestjs/common';
export type NativeCostCenter = {id:string;companyId:string;code:string;nameAr:string;nameEn:string;
 type:string;parentId:string|null;active:boolean;createdBy:string|null;source:Record<string,unknown>};
const bad=()=>new BadRequestException('native_cost_center_manifest_invalid');
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9._:-]{1,220}$/.test(v);
const text=(v:unknown,min:number,max:number):v is string=>typeof v==='string'&&v.length>=min&&v.length<=max&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
/** Definition graph only: no cost_center_access, assignments, journals or
 * source-role inference. Parent-first ordering is iterative for deep trees.
 */
export function validateNativeCostCenters(value:unknown,companies:Set<string>):NativeCostCenter[]{
 if(!Array.isArray(value))throw bad();
 const centers=new Map<string,NativeCostCenter>(),codes=new Set<string>();
 for(const c of value){
  if(!obj(c)||Object.keys(c).sort().join(',')!==['id','companyId','code','nameAr','nameEn','type','parentId','active','createdBy','source'].sort().join(','))throw bad();
  if(!id(c.id)||!id(c.companyId)||!companies.has(c.companyId)||!text(c.code,2,32)||!text(c.nameAr,2,120)||!text(c.nameEn,2,120)||
    !['branch','department','project','other'].includes(c.type as string)||typeof c.active!=='boolean'||
    (c.parentId!==null&&!id(c.parentId))||(c.createdBy!==null&&!id(c.createdBy))||!obj(c.source)||
    centers.has(c.id)||codes.has(c.companyId+'\0'+c.code)||
    (c.source.local_pending!==undefined&&c.source.local_pending!==false&&c.source.local_pending!==0))throw bad();
  for(const key of ['_company','company_id','companyId'])if(c.source[key]!=null&&c.source[key]!==c.companyId)throw bad();
  for(const [key,expected] of Object.entries({id:c.id,code:c.code,name_ar:c.nameAr,name_en:c.nameEn,center_type:c.type,parent_id:c.parentId,created_by:c.createdBy})){
   if(c.source[key]!==undefined&&c.source[key]!==expected)throw bad();
  }
  if(c.source.is_active!==undefined){const active=c.source.is_active;
   if(![true,false,0,1].includes(active as boolean|number)||Boolean(active)!==c.active)throw bad();}
  centers.set(c.id,c as NativeCostCenter);codes.add(c.companyId+'\0'+c.code);
 }
 const ordered:NativeCostCenter[]=[],children=new Map<string,NativeCostCenter[]>();
 for(const c of centers.values()){
  if(c.parentId===null){ordered.push(c);continue;}
  const p=centers.get(c.parentId);if(!p||p.id===c.id||p.companyId!==c.companyId||!p.active)throw bad();
  const list=children.get(p.id)??[];list.push(c);children.set(p.id,list);
 }
 for(let i=0;i<ordered.length;i++)for(const child of children.get(ordered[i].id)??[])ordered.push(child);
 if(ordered.length!==centers.size)throw bad();return ordered;
}
