import type { DatabaseSync } from 'node:sqlite';
import { ConflictException } from '@nestjs/common';
import { prepareNativeIdentity } from './native-identity-manifest';
import { nativePlanHash } from './native-permission-plan';
export const identityReconcileConflict=()=>new ConflictException('native_identity_reconciliation_requires_review');
export type IdentityReconcileInput={workspaceId:string;ownerId:string;identity:unknown;identityRequestHash:string;targets:string[];challenge:string};

/** IDs and owner flags are original immutable bindings. This operation updates
 * only explicitly selected CANONICAL login/contact/credential/status fields.
 * Source roles/scopes are not grants and are deliberately never applied here.
 */
export function nativeIdentityReconcileState(db:DatabaseSync,c:IdentityReconcileInput){
 const original=db.prepare('SELECT owner_user_id,source_scopes_json FROM native_identity_imports WHERE workspace_id=?').get(c.workspaceId);
 if(!original||original.owner_user_id!==c.ownerId||!db.prepare("SELECT 1 FROM users WHERE id=? AND status='active'").get(c.ownerId))throw identityReconcileConflict();
 const input=prepareNativeIdentity(c.identity,c.workspaceId),source=JSON.parse(original.source_scopes_json as string) as Array<{id:string;isWorkspaceOwner:boolean}>;
 if(input.requestHash!==c.identityRequestHash||input.manifest.ownerId!==c.ownerId||input.users.length!==source.length)throw identityReconcileConflict();
 for(const user of input.users)if(!source.some(p=>p.id===user.id&&p.isWorkspaceOwner===user.isWorkspaceOwner))throw identityReconcileConflict();
 const changes=c.targets.map(userId=>{
  const next=input.users.find(u=>u.id===userId);
  const row=db.prepare('SELECT id,email,phone,password_hash,display_name,status FROM users WHERE id=?').get(userId);
  const contact=db.prepare('SELECT email,phone,duplicate_acknowledged FROM account_contacts WHERE user_id=?').get(userId);
  if(!next||!row||!contact)throw identityReconcileConflict();
  // Do not silently displace another account, including numeric alias vs phone
  // lookup collisions. Alias swaps require their own explicitly reviewed policy.
  for(const alias of [next.loginIdentifier,next.loginPhone]){
   if(alias!==null&&db.prepare('SELECT 1 FROM users WHERE id<>? AND (email=? COLLATE NOCASE OR phone=?) LIMIT 1').get(userId,alias,alias))throw identityReconcileConflict();
  }
  const before={loginIdentifier:row.email,loginPhone:row.phone,contactEmail:contact.email,contactPhone:contact.phone,displayName:row.display_name,status:row.status};
  const after={loginIdentifier:next.loginIdentifier,loginPhone:next.loginPhone,contactEmail:next.contactEmail,contactPhone:next.contactPhone,displayName:next.displayName,status:!next.isActive?'suspended':next.mustChangePassword?'pending':'active'};
  const fields=(Object.keys(after) as Array<keyof typeof after>).filter(k=>before[k]!==after[k]).map(field=>({field,before:before[field],after:after[field]}));
  const credentialChanged=row.password_hash!==next.verifier;
  const securityChanged=credentialChanged||before.loginIdentifier!==after.loginIdentifier||before.loginPhone!==after.loginPhone||before.status!==after.status;
  const sessions=db.prepare('SELECT id,family_id,revoked_at,expires_at FROM refresh_sessions WHERE user_id=? ORDER BY id').all(userId);
  const sessionsToRevoke=securityChanged?sessions.filter(s=>s.revoked_at===null).length:0;
  return {userId,next,row,contact,fields,credentialChanged,securityChanged,sessions,sessionsToRevoke,changed:fields.length>0||credentialChanged};
 });
 const generation={audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version};
 return {changes,targetHash:nativePlanHash({generation,changes}),changedUsers:changes.filter(u=>u.changed).length};
}
