import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { nativePlanHash } from '../auth/native-permission-plan';
import { keyConflict } from './native-account-key-review';
const entries=new WeakMap<DatabaseSync,{summary:Record<string,unknown>;bytes:Buffer;next:number}>();
export const accountKeyPageHash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
/** Proposed private paging only. One connection-bound review, never persisted.
 * Retrieving pages is not human consent. Restart/new preview requires reread.
 */
export function forgetAccountKeyPages(db:DatabaseSync){entries.delete(db);}
export function accountKeyReviewSummary(full:Record<string,unknown>,bytes:Buffer){
 const {deltas,...base}=full;void deltas;
 return {...base,review_hash:accountKeyPageHash(bytes),review_bytes:bytes.length,review_chunks:Math.ceil(bytes.length/4096),review_chunk_bytes:4096};
}
export function rememberAccountKeyPages(db:DatabaseSync,summary:Record<string,unknown>,bytes:Buffer){entries.set(db,{summary,bytes,next:0});}
function current(db:DatabaseSync,summary:Record<string,unknown>){
 const e=entries.get(db);
 if(!e||nativePlanHash(e.summary)!==nativePlanHash(summary)||typeof summary.expires_at!=='number'||summary.expires_at<Date.now())throw keyConflict();
 return e;
}
export function accountKeyReviewPage(db:DatabaseSync,summary:Record<string,unknown>,index:number){
 const e=current(db,summary),count=Math.ceil(e.bytes.length/4096);
 if(!Number.isSafeInteger(index)||index<0||index>=count||index>e.next||index<e.next-1)throw keyConflict();
 const bytes=e.bytes.subarray(index*4096,Math.min((index+1)*4096,e.bytes.length));e.next=Math.max(e.next,index+1);
 return {review_hash:summary.review_hash,review_bytes:e.bytes.length,chunk_index:index,total_chunks:count,chunk_hash:accountKeyPageHash(bytes),chunk_base64:bytes.toString('base64')};
}
export function requireCompleteAccountKeyPages(db:DatabaseSync,summary:Record<string,unknown>){
 const e=current(db,summary);if(e.next!==Math.ceil(e.bytes.length/4096))throw keyConflict();
}
