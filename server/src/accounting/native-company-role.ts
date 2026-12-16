import type { DatabaseSync } from 'node:sqlite';
import { nativePlanHash } from '../auth/native-permission-plan';

type ImportedRole = { id: string; code: string; userId: string; companyId: string;workspaceId:string;permissions?:string[] };

/** Immutable receipts identify ORIGINAL private role ownership only. They never
 * establish current permission, membership, user status or eligibility to grant.
 */
export function nativeCompanyRoles(db: DatabaseSync, companyId: string): Map<string, ImportedRole> {
  const roles = new Map<string, ImportedRole>();
  const rows = db.prepare('SELECT workspace_id,plan_json FROM native_permission_imports').all();
  for (const row of rows) {
    const plan = JSON.parse(row.plan_json as string) as { grants: Array<{userId: string; companyId: string}> };
    for (const grant of plan.grants) {
      if (grant.companyId !== companyId) continue;
      const hash = nativePlanHash([row.workspace_id, grant.userId, companyId]);
      const code = 'native:v1:' + hash;
      roles.set(code, { id: 'native-role-' + hash, code, userId: grant.userId, companyId,workspaceId:row.workspace_id as string });
    }
  }
  const receipts=db.prepare('SELECT workspace_id,receipt_json FROM native_permission_reconciliations').all();
  for(const row of receipts){
    const receipt=JSON.parse(row.receipt_json as string);
    if(receipt.changed_source_policy!==true)continue;
    for(const scope of receipt.scopes){
      if(scope.company_id!==companyId)continue;
      const permissions=scope.permissions_after as string[];
      const hash=nativePlanHash([row.workspace_id,scope.user_id,companyId,permissions]);
      const code='native:v2:'+hash;
      if(scope.role_id!=='native-policy-'+hash||scope.role_code!==code)throw new Error('native_policy_proof_invalid');
      roles.set(code,{id:scope.role_id,code,userId:scope.user_id,companyId,workspaceId:row.workspace_id as string,permissions});
    }
  }
  return roles;
}

/** Real effective permissions, not an admin/owner role name. Must be queried in
 * the caller's transaction before and after a potentially destructive change.
 */
export function activeCompanyManagers(db: DatabaseSync, companyId: string): string[] {
  return db.prepare(`SELECT a.user_id FROM user_company_access a
    JOIN users u ON u.id=a.user_id AND u.status='active'
    JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
    JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id
    WHERE a.company_id=? AND p.code IN ('companies:manage','users:manage')
    GROUP BY a.user_id HAVING COUNT(DISTINCT p.code)=2`).all(companyId).map(r => r.user_id as string);
}
