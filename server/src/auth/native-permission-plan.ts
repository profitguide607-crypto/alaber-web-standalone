import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type NativeSourceScope={id:string;isWorkspaceOwner:boolean;isActive:boolean;mustChangePassword:boolean;
 scopes:Array<{companyId:string;roles:string[];permissions:string[]}>};
export type NativePermissionPlan={catalog:string[];companies:string[];grants:Array<{
 userId:string;companyId:string;permissions:string[];sourceRoles:string[];workspaceOwner:boolean;sourceActive:boolean;mustChangePassword:boolean}>};
const bad=()=>new BadRequestException('native_permission_plan_requires_review');
const unique=(v:unknown,max=500):v is string[]=>Array.isArray(v)&&v.length<=max&&v.every(x=>typeof x==='string'&&x.length>0&&x.length<=240)&&new Set(v).size===v.length;
export const nativePlanHash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Identity source snapshots, NOT caller authored role names, are authoritative.
 * A private role represents exactly ONE user/company set. A future permission
 * appearing in the server catalog must not silently be inherited by an old plan.
 */
export function nativePermissionPlan(source:NativeSourceScope[],companies:string[],catalog:string[]):NativePermissionPlan {
 if(!unique(companies,100000)||!companies.length||!unique(catalog)||!catalog.length||!Array.isArray(source)||!source.length)throw bad();
 const ids=new Set<string>(),companySet=new Set(companies),permissionSet=new Set(catalog);
 const grants:NativePermissionPlan['grants']=[];
 for(const user of [...source].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)){
  if(!user||typeof user.id!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/.test(user.id)||ids.has(user.id)||
   typeof user.isWorkspaceOwner!=='boolean'||typeof user.isActive!=='boolean'||typeof user.mustChangePassword!=='boolean'||!Array.isArray(user.scopes))throw bad();
  ids.add(user.id);const scopes=new Map<string,NativeSourceScope['scopes'][number]>();
  for(const scope of user.scopes){
   if(!scope||!companySet.has(scope.companyId)||scopes.has(scope.companyId)||!unique(scope.roles)||!unique(scope.permissions)||
     scope.permissions.some(p=>!permissionSet.has(p)))throw bad();
   scopes.set(scope.companyId,scope);
  }
  const assigned=user.isWorkspaceOwner?[...companies]:[...scopes.keys()];
  for(const company of assigned.sort()){
   const original=scopes.get(company);
   grants.push({userId:user.id,companyId:company,permissions:[...(user.isWorkspaceOwner?catalog:original!.permissions)].sort(),
    sourceRoles:[...(original?.roles??[])].sort(),workspaceOwner:user.isWorkspaceOwner,sourceActive:user.isActive,mustChangePassword:user.mustChangePassword});
  }
 }
 return {catalog:[...catalog].sort(),companies:[...companies].sort(),grants};
}
