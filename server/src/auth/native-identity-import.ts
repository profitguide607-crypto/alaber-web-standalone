import { ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { prepareNativeIdentity } from './native-identity-manifest';

/** Native private launch channel only. This writes the existing identity into
 * the CANONICAL tables, never a replacement login/session engine. All aliases,
 * contacts and the exact source grants snapshot commit with the immutable receipt.
 * Zero company/global grants are applied and native authority stays quarantined.
 */
export function importNativeIdentity(db:DatabaseSync,body:unknown,workspaceId:string) {
  const input=prepareNativeIdentity(body,workspaceId), {manifest,users}=input;
  db.exec('BEGIN IMMEDIATE');
  try {
    const previous=db.prepare('SELECT * FROM native_identity_imports WHERE workspace_id=? OR operation_id=?')
      .all(workspaceId,input.operationId) as Array<{workspace_id:string;operation_id:string;request_hash:string;receipt_json:string}>;
    if(previous.length) {
      if(previous.length!==1||previous[0].workspace_id!==workspaceId||previous[0].operation_id!==input.operationId||
        previous[0].request_hash!==input.requestHash)throw new ConflictException('native_identity_import_existing_binding');
      const receipt=JSON.parse(previous[0].receipt_json);
      db.exec('COMMIT');return receipt;
    }
    // Preserve the two exact closed, non-authenticatable migration-owned guest
    // placeholders. They are NOT real logins and are never deleted or modified.
    // Never merge by name/phone/email or overwrite an already-owned server. A
    // restore/reconciliation path is required for any pre-existing account.
    if(db.prepare(`SELECT 1 FROM users WHERE NOT (
        password_hash='!disabled!' AND status='closed' AND phone IS NULL AND
        ((id='guest-user-company1' AND email='guest-company1@guest.invalid') OR
         (id='guest-user-company2' AND email='guest-company2@guest.invalid'))
      ) LIMIT 1`).get()||
       db.prepare('SELECT 1 FROM refresh_sessions LIMIT 1').get()||
       db.prepare('SELECT 1 FROM native_identity_imports LIMIT 1').get()) {
      throw new ConflictException('native_identity_import_target_not_empty');
    }
    for(const user of users) {
      const status=!user.isActive?'suspended':user.mustChangePassword?'pending':'active';
      db.prepare(`INSERT INTO users(id,email,phone,password_hash,display_name,status) VALUES(?,?,?,?,?,?)`)
        .run(user.id,user.loginIdentifier,user.loginPhone,user.verifier,user.displayName,status);
      db.prepare('INSERT INTO account_contacts(user_id,email,phone,duplicate_acknowledged) VALUES(?,?,?,?)')
        .run(user.id,user.contactEmail,user.contactPhone,1);
    }
    const receipt={protocol:'native-identity-import-v1',workspace_id:workspaceId,
      owner_user_id:manifest.ownerId,operation_id:input.operationId,request_hash:input.requestHash,
      imported_users:users.length,imported_contacts:users.length,
      imported_scope_snapshots:users.reduce((n,u)=>n+u.scopes.length,0),
      identity_imported:true,grants_permissions:false,business_data_imported:false,
      authority_activated:false,phone_ownership_verified:false};
    db.prepare(`INSERT INTO native_identity_imports(workspace_id,owner_user_id,operation_id,request_hash,source_scopes_json,receipt_json)
      VALUES(?,?,?,?,?,?)`).run(workspaceId,manifest.ownerId,input.operationId,input.requestHash,input.sourceScopes,JSON.stringify(receipt));
    db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,'identity.native_import','workspace',?,?)`).run(input.operationId,manifest.ownerId,workspaceId,
      JSON.stringify({request_hash:input.requestHash,users:users.length,grants_permissions:false,business_data_imported:false,authority_activated:false}));
    if(db.prepare('PRAGMA foreign_key_check').get())throw new ConflictException('native_identity_import_reference_conflict');
    db.exec('COMMIT');return receipt;
  } catch(error) {
    db.exec('ROLLBACK');
    if(error instanceof ConflictException)throw error;
    // Do not surface SQLite rows, uniqueness values, credential material or body.
    throw new ConflictException('native_identity_import_commit_failed');
  }
}
