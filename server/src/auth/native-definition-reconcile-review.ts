import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { nativePlanHash } from './native-permission-plan';
import { DefinitionReconcileCommand,verifyDefinitionOwner } from './native-definition-reconcile-storage';
import { definitionConflict } from './native-definition-reconcile-mapping';
const cache=new WeakMap<DatabaseSync,{preview:Record<string,unknown>;bytes:Buffer;generation:string}>();
export const reviewHash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
export function definitionGeneration(db:DatabaseSync){return nativePlanHash({audit:db.prepare('SELECT coalesce(max(rowid),0) n FROM audit_log').get()!.n,writes:db.prepare('SELECT total_changes() n').get()!.n,dataVersion:db.prepare('PRAGMA data_version').get()!.data_version});}
/** One bounded, expiring private review per authority connection. No DB writes
 * for preview/review, no plaintext credentials, no cache required at commit.
 * Restart or a newer preview requires a fresh review instead of stale reuse.
 */
export function rememberDefinitionReview(db:DatabaseSync,preview:Record<string,unknown>,bytes:Buffer){cache.set(db,{preview,bytes,generation:definitionGeneration(db)});}
export function nativeDefinitionReviewChunk(db:DatabaseSync,c:DefinitionReconcileCommand){
 verifyDefinitionOwner(db,c);
 const entry=cache.get(db),p=c.preview;
 if(!entry||!p||nativePlanHash(p)!==nativePlanHash(entry.preview)||p.workspace_id!==c.workspaceId||p.owner_user_id!==c.ownerId||p.transfer_id!==c.transferId||p.manifest_hash!==c.manifestHash||p.identity_request_hash!==c.identityRequestHash||p.challenge!==c.challenge||typeof p.expires_at!=='number'||p.expires_at<Date.now()||entry.generation!==definitionGeneration(db)||!Number.isSafeInteger(c.chunkIndex)||c.chunkIndex!<0||c.chunkIndex!>=(p.review_chunks as number))throw definitionConflict();
 const bytes=entry.bytes.subarray(c.chunkIndex!*4096,Math.min(entry.bytes.length,(c.chunkIndex!+1)*4096));
 return {protocol:c.protocol,workspace_id:c.workspaceId,owner_user_id:c.ownerId,transfer_id:c.transferId,manifest_hash:c.manifestHash,target_hash:p.target_hash,review_hash:p.review_hash,chunk_index:c.chunkIndex,total_chunks:p.review_chunks,chunk_hash:reviewHash(bytes),chunk_base64:bytes.toString('base64'),authority_activated:false};
}
