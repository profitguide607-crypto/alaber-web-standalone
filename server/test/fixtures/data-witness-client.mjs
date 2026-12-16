// Isolated protocol reference, NOT production Flutter/server enrollment.
// Encrypts JSON DATA only. No media types/files, old media vault or chat store.
import {createCipheriv,createDecipheriv,randomBytes,createHash,createHmac} from 'node:crypto';
import {canonical,digest,nonce,signed,verified,fail,independent} from '../../dist/data-witness/witness-crypto.js';
export class WitnessClientReference {
 constructor({send,scope,device,signing,serverPublic,serverKeyId,epoch,dataKey,localAudit,forbiddenRoots}){if(!Array.isArray(forbiddenRoots)||forbiddenRoots.length<2)fail();const seed=Buffer.from(signing.export({format:'jwk'}).d,'base64url');try{independent([seed,dataKey,localAudit],forbiddenRoots);}finally{seed.fill(0);}Object.assign(this,{send,scope,device,signing,serverPublic,serverKeyId,epoch,dataKey,localAudit});this.pending=null;this.local=null;}
 frame(protocol,body){return signed({protocol,scope:this.scope,device:this.device,nonce:nonce(),issued_at:Date.now(),body},this.signing);}
 async request(protocol,body){const f=this.frame(protocol,body),raw=await this.send(f),response=verified(raw,this.serverPublic);if(response.protocol!=='data-witness-response-v1'||response.request!==f.nonce||response.scope!==this.scope||response.device!==this.device||response.epoch!==this.epoch||response.key_id!==this.serverKeyId||response.expires_at<Date.now()||response.expires_at>Date.now()+35000)fail();return {...response,signature:raw.signature};}
 async prepare(record){
  if(this.pending)fail();
  if(!record||record.kind!=='data'||Object.keys(record).sort().join('|')!=='kind|payload'||typeof record.payload!=='object'||record.payload===null)fail();
  const serialized=canonical(record);if(Buffer.byteLength(serialized)>16384||/"(?:media|attachment|file|bytes)"\s*:/.test(serialized))fail();
  const base=await this.request('data-witness-read-v1',{});
  // Never rebind stale local data to a newly observed server head.
  if((!this.local&&base.sequence!==0)||(this.local&&(this.local.sequence!==base.sequence||this.local.head!==base.head)))fail();
  const operation=nonce(),aad={scope:this.scope,device:this.device,operation,previous:base.head};
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',this.dataKey,iv);cipher.setAAD(Buffer.from(canonical(aad)));const data=Buffer.concat([cipher.update(serialized),cipher.final()]);
  const object={aad,iv:iv.toString('base64url'),tag:cipher.getAuthTag().toString('base64url'),data:data.toString('base64url')};
  const intent={scope:this.scope,device:this.device,operation,expected_sequence:base.sequence,expected_head:base.head,next_head:digest(object)};
  const review={object,intent,command:digest(intent),base,approved:false,expires_at:Date.now()+30000};
  return {...review,review_proof:createHmac('sha256',this.localAudit).update('review\0'+canonical(review)).digest('hex')};
 }
 async save(prepared,{approved=false,beforeAudit=()=>{},afterStage=()=>{},afterRemote=()=>{}}={}){
  if(!approved||this.pending)fail();
  const {review_proof,...review}=prepared;
  if(createHmac('sha256',this.localAudit).update('review\0'+canonical(review)).digest('hex')!==review_proof||review.expires_at<Date.now()||digest(review.object)!==review.intent.next_head||digest(review.intent)!==review.command)fail();
  const copy=JSON.parse(canonical(prepared));copy.approved=true;
  // Reference atomic stage: audit hook happens before publishing pending state.
  beforeAudit();this.pending={...copy,proof:createHmac('sha256',this.localAudit).update(canonical(copy)).digest('hex')};
  await afterStage();
  const body={operation:copy.intent.operation,expected_sequence:copy.intent.expected_sequence,expected_head:copy.intent.expected_head,next_head:copy.intent.next_head,base:copy.base};
  const response=await this.request('data-witness-commit-v1',body);
  await afterRemote();return this.finish(response);
 }
 finish(response){
  if(!this.pending||response.status!=='committed'||response.command!==this.pending.command||response.operation!==this.pending.intent.operation||response.sequence!==this.pending.intent.expected_sequence+1||response.head!==this.pending.intent.next_head)fail();
  const commit=verified(response.commit,this.serverPublic);
  if(commit.protocol!=='data-witness-commit-receipt-v1'||digest(this.pending.object)!==this.pending.intent.next_head)fail();
  if(commit.key_id!==this.serverKeyId||commit.epoch!==this.epoch||commit.scope!==this.scope||commit.device!==this.device||commit.command!==this.pending.command||commit.operation!==this.pending.intent.operation||commit.previous!==this.pending.intent.expected_head||commit.sequence!==response.sequence||commit.head!==response.head)fail();
  const {proof,...body}=this.pending;if(createHmac('sha256',this.localAudit).update(canonical(body)).digest('hex')!==proof)fail();
  this.local={...this.pending,sequence:response.sequence,head:response.head,receipt:response.commit};this.pending=null;return {stored:true,sequence:this.local.sequence,operation:commit.operation};
 }
 async recover(){
  if(!this.pending)return 'no_pending';const {proof,...body}=this.pending;
  if(createHmac('sha256',this.localAudit).update(canonical(body)).digest('hex')!==proof)fail();
  const r=await this.request('data-witness-status-v1',{operation:this.pending.intent.operation,command:this.pending.command});
  if(r.status==='not_found')return 'fresh_owner_approval_required';return this.finish(r);
 }
 async read(){
  if(!this.local||this.pending)fail();
  const {proof,sequence,head,receipt,...original}=this.local;
  if(createHmac('sha256',this.localAudit).update(canonical(original)).digest('hex')!==proof)fail();
  const stored=verified(receipt,this.serverPublic);
  if(stored.protocol!=='data-witness-commit-receipt-v1'||stored.scope!==this.scope||stored.device!==this.device||stored.epoch!==this.epoch||stored.sequence!==sequence||stored.head!==head||stored.command!==this.local.command)fail();const current=await this.request('data-witness-read-v1',{});
  if(current.sequence!==this.local.sequence||current.head!==this.local.head)fail();
  const o=this.local.object,decipher=createDecipheriv('aes-256-gcm',this.dataKey,Buffer.from(o.iv,'base64url'));decipher.setAAD(Buffer.from(canonical(o.aad)));decipher.setAuthTag(Buffer.from(o.tag,'base64url'));
  if(digest(o)!==current.head)fail();return JSON.parse(Buffer.concat([decipher.update(Buffer.from(o.data,'base64url')),decipher.final()]).toString('utf8'));
 }
}
