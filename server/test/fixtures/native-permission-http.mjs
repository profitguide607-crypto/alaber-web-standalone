import assert from 'node:assert/strict';
import { definitionManifest,transfer,harness,workspace,identityCommand,credential } from './native-definition-http.mjs';
import permissionPlan from '../../dist/auth/native-permission-plan.js';
const {nativePermissionPlan,nativePlanHash}=permissionPlan;
export const company='local-definition-company',other='local-permission-company';
export const user=(id,scopes,flags={})=>({id,loginIdentifier:id,loginPhone:null,contactEmail:id+'@example.invalid',contactPhone:null,displayName:id,
 isActive:true,mustChangePassword:false,isWorkspaceOwner:false,credential,scopes,...flags});
export const scope=(companyId,permissions)=>({companyId,roles:['admin','owner'],permissions});
export function users(){return [user('original-staff',[scope(company,['catalog:read']),scope(other,['orders:read'])]),
 user('original-suspended',[scope(company,['catalog:read'])],{isActive:false}),user('original-pending',[scope(company,['catalog:read'])],{mustChangePassword:true})];}
export async function setup({source=users(),definitions=true}={}){
 const h=await harness({users:source});
 try{
  const m=definitionManifest();m.identityRequestHash=identityCommand(source).requestHash;
  m.companies.push({...m.companies[0],id:other,code:'PERM-2'});
  const t=transfer(m);if(definitions){for(const c of t.chunks)assert.equal((await h.send(c)).status,200);assert.equal((await h.send(t.commit)).status,200);}
  const catalog=h.db.prepare('SELECT code FROM permissions ORDER BY code').all().map(p=>p.code);
  const snapshot=JSON.parse(h.db.prepare('SELECT source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(workspace).source_scopes_json);
  const plan=nativePermissionPlan(snapshot,m.companies.map(c=>c.id).sort(),catalog);
  const base={protocol:'native-permission-import-v1',workspaceId:workspace,ownerId:'definition-owner',identityRequestHash:m.identityRequestHash,definitionManifestHash:t.manifestHash};
  const requestHash=nativePlanHash({...base,plan});
  return {...h,catalog,plan,command:{...base,catalog,requestHash,operationId:'native-permissions-'+requestHash,confirmed:true}};
 }catch(error){await h.close();throw error;}
}
