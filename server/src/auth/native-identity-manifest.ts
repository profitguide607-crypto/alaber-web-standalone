import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { encodeLocalCredentialVerifier } from './password-verifier';

export type NativeIdentityUser = {id:string; loginIdentifier:string; loginPhone:string|null;
  contactEmail:string; contactPhone:string|null; displayName:string; isActive:boolean;
  mustChangePassword:boolean; isWorkspaceOwner:boolean; credential:string; scopes:unknown[]};
export type NativeIdentityManifest = {protocol:string; workspaceId:string; ownerId:string;
  deviceId:string; users:NativeIdentityUser[]};
export type PreparedIdentity = {manifest:NativeIdentityManifest; users:Array<NativeIdentityUser & {verifier:string}>;
  requestHash:string; operationId:string; sourceScopes:string};
const bad=()=>new BadRequestException('native_identity_manifest_invalid');
const id=(v:unknown):v is string=>typeof v==='string' && /^[A-Za-z0-9._:-]{1,160}$/.test(v);
function text(v:unknown,max:number,empty=false):v is string {
  return typeof v==='string' && (empty||v.length>0) && v.length<=max && v.trim()===v && !/[\x00-\x1f\x7f]/.test(v);
}
function record(v:unknown):v is Record<string,unknown> {return !!v && typeof v==='object' && !Array.isArray(v);}
function keys(v:Record<string,unknown>,expected:string[]) {
  if(Object.keys(v).sort().join(',')!==expected.sort().join(','))throw bad();
}

/** Strict fixed-cost parsing. No password/claim is accepted as an admin grant.
 * Existing role labels/permission sets are preserved for later reconciliation,
 * not activated by importing identity. Unknown/duplicate input is rejected.
 */
export function prepareNativeIdentity(body:unknown,workspaceId:string):PreparedIdentity {
  if(!record(body))throw bad();
  keys(body,['protocol','manifestJson','requestHash','operationId','confirmed']);
  if(body.protocol!=='native-identity-import-v1'||body.confirmed!==true||
    typeof body.manifestJson!=='string'||Buffer.byteLength(body.manifestJson)>768*1024||
    typeof body.requestHash!=='string'||!/^[a-f0-9]{64}$/.test(body.requestHash)||
    !id(body.operationId))throw bad();
  const hash=createHash('sha256').update(body.manifestJson).digest('hex');
  if(hash!==body.requestHash)throw bad();
  let value:unknown;try{value=JSON.parse(body.manifestJson);}catch{throw bad();}
  if(!record(value))throw bad();keys(value,['protocol','workspaceId','ownerId','deviceId','users']);
  if(value.protocol!=='native-identity-import-v1'||value.workspaceId!==workspaceId||
    !id(value.ownerId)||!id(value.deviceId)||!Array.isArray(value.users)||value.users.length===0||value.users.length>1000)throw bad();
  const expected=createHash('sha256').update(value.ownerId+'\u0000'+value.deviceId).digest('hex');
  if(expected!==workspaceId)throw bad();
  const ids=new Set<string>(),aliases=new Set<string>(),phones=new Set<string>();
  const users:Array<NativeIdentityUser & {verifier:string}>=[];
  for(const row of value.users) {
    if(!record(row))throw bad();keys(row,['id','loginIdentifier','loginPhone','contactEmail','contactPhone',
      'displayName','isActive','mustChangePassword','isWorkspaceOwner','credential','scopes']);
    if(!id(row.id)||ids.has(row.id)||!text(row.loginIdentifier,254)||
      row.loginIdentifier!==row.loginIdentifier.toLowerCase()||aliases.has(row.loginIdentifier)||
      !text(row.contactEmail,254,true)||!text(row.displayName,240)||
      typeof row.isActive!=='boolean'||typeof row.mustChangePassword!=='boolean'||typeof row.isWorkspaceOwner!=='boolean'||
      !Array.isArray(row.scopes)||row.scopes.length>1000||
      (row.contactPhone!==null&&!text(row.contactPhone,40,true))||
      (row.loginPhone!==null&&(typeof row.loginPhone!=='string'||!/^\+?[0-9]{8,15}$/.test(row.loginPhone)||phones.has(row.loginPhone))))throw bad();
    const scopes=new Set<string>();
    for(const scope of row.scopes) {
      if(!record(scope))throw bad();keys(scope,['companyId','roles','permissions']);
      if(!id(scope.companyId)||scopes.has(scope.companyId)||!Array.isArray(scope.roles)||!Array.isArray(scope.permissions)||
        scope.roles.length>500||scope.permissions.length>500||
        [...scope.roles,...scope.permissions].some(v=>!text(v,160))||
        new Set(scope.roles).size!==scope.roles.length||new Set(scope.permissions).size!==scope.permissions.length)throw bad();
      scopes.add(scope.companyId);
    }
    let verifier:string;try{verifier=encodeLocalCredentialVerifier(row.credential as string);}catch{throw bad();}
    ids.add(row.id);aliases.add(row.loginIdentifier);if(row.loginPhone!==null)phones.add(row.loginPhone as string);
    users.push({...row as NativeIdentityUser,verifier});
  }
  const owner=users.find(u=>u.id===value.ownerId);
  if(!owner||!owner.isWorkspaceOwner||!owner.isActive||owner.mustChangePassword)throw bad();
  // A numeric login alias cannot collide with another user's phone lookup.
  for(const user of users)if(user.loginPhone && aliases.has(user.loginPhone) && user.loginIdentifier!==user.loginPhone)throw bad();
  const manifest=value as NativeIdentityManifest;
  const sourceScopes=JSON.stringify(users.map(u=>({id:u.id,isWorkspaceOwner:u.isWorkspaceOwner,
    isActive:u.isActive,mustChangePassword:u.mustChangePassword,scopes:u.scopes})));
  return {manifest,users,requestHash:hash,operationId:body.operationId,sourceScopes};
}
