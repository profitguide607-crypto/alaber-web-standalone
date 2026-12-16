import type { DatabaseSync } from 'node:sqlite';
import { approvedAccountKey,keyConflict } from './native-account-key-review';

/** Read-only overlay for a formerly-null original key. Never edits the source
 * manifest, v2 vocabulary, canonical row, privileges or receipt history.
 * Only the exact workspace/company/account receipt can explain divergence.
 */
export function nativeAccountDefinitionKey(db:DatabaseSync,workspace:string,original:{id:string;companyId:string;systemKey:string|null}){
 const row=db.prepare('SELECT company_id,system_key FROM accounts WHERE id=?').get(original.id);
 if(!row||row.company_id!==original.companyId)throw keyConflict();
 if(row.system_key===original.systemKey)return original.systemKey;
 if(original.systemKey!==null||typeof row.system_key!=='string'||approvedAccountKey(db,workspace,original.companyId,original.id)!==row.system_key)throw keyConflict();
 return row.system_key;
}
