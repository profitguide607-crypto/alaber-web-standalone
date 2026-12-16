import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { accountingTransaction } from '../accounting/accounting-utils';

export type CommandScope={company:string;actor:string;family:'shipping'|'aftercare';resource:string;action:string;key:string;legacyScope:string};
type Decision={protocol:string;request_hash:string;outcome:'applied'|'rejected';effect_committed:number;result_json:string|null;status_code:number;error_code:string|null;created_at:string};
/** Wire JSON only: fixed property order across clients, arrays preserved, safe integers. */
export function commandHash(input:unknown):string{
 const sort=(v:unknown):unknown=>{
  if(v===null||typeof v==='string'||typeof v==='boolean')return v;
  if(typeof v==='number'&&Number.isSafeInteger(v))return v;
  if(Array.isArray(v))return v.map(sort);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort((v as Record<string,unknown>)[k])]));
  throw new BadRequestException('Unsupported command JSON value');
 };
 return createHash('sha256').update(JSON.stringify(sort(JSON.parse(JSON.stringify(input))))).digest('hex');
}
export function decisionRow(db:DatabaseSync,s:Omit<CommandScope,'legacyScope'>){
 return db.prepare(`SELECT protocol,request_hash,outcome,effect_committed,result_json,status_code,error_code,created_at FROM command_decisions
 WHERE company_id=? AND actor_id=? AND family=? AND resource_id=? AND action=? AND command_key=?`).get(s.company,s.actor,s.family,s.resource,s.action,s.key) as Decision|undefined;
}
export function publicDecision(s:Omit<CommandScope,'legacyScope'>,row:Decision){
 return {protocol:row.protocol,companyId:s.company,actorId:s.actor,family:s.family,resourceId:s.resource,action:s.action,key:s.key,
 requestHash:row.request_hash,outcome:row.outcome,effectCommitted:row.effect_committed===1,statusCode:row.status_code,errorCode:row.error_code,
 result:row.result_json?JSON.parse(row.result_json):null,createdAt:row.created_at};
}
/** One write transaction: savepoint rollback precedes a durable, terminal rejection.
 * Unknown failures, authorization errors and legacy-key conflicts never yield negative proof.
 * This function replaces, never nests inside, the command's outer transaction. */
export function recordedCommand<T>(db:DatabaseSync,s:CommandScope,input:unknown,work:()=>T):T{
 if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(s.key??''))throw new BadRequestException('Stable command key required');
 const hash=commandHash(input);
 let rejection:HttpException|undefined;
 const result=accountingTransaction(db,()=>{
  const prior=decisionRow(db,s);
  if(prior){
   if(prior.request_hash!==hash)throw new ConflictException('Command key reused with different wire JSON');
   if(prior.outcome==='applied')return JSON.parse(prior.result_json!) as T;
   rejection=new HttpException({code:'command_terminally_rejected',decision:publicDecision(s,prior)},prior.status_code);
   return undefined;
  }
  if(db.prepare('SELECT 1 FROM command_decisions WHERE company_id=? AND actor_id=? AND family=? AND command_key=?').get(s.company,s.actor,s.family,s.key))throw new ConflictException('Command key belongs to another resource or action');
  // A legacy receipt may describe a previous committed effect. Do not label its conflicts as no-effect.
  const legacy=db.prepare('SELECT 1 FROM idempotency_records WHERE scope=? AND idempotency_key=?').get(s.legacyScope,s.key);
  db.exec('SAVEPOINT command_effect');
  let outcome:'applied'|'rejected'='applied',value:T|undefined,status=200;
  try{value=work();if(value===undefined||typeof (value as {then?:unknown})?.then==='function')throw new Error('Synchronous JSON command result required');db.exec('RELEASE command_effect');}
  catch(error){
   db.exec('ROLLBACK TO command_effect');db.exec('RELEASE command_effect');
   if(!(error instanceof HttpException)||![400,404,409].includes(error.getStatus())||legacy)throw error;
   rejection=error;status=error.getStatus();outcome='rejected';
  }
  db.prepare(`INSERT INTO command_decisions(company_id,actor_id,family,resource_id,action,command_key,legacy_scope,protocol,request_hash,
   outcome,effect_committed,result_json,status_code,error_code) VALUES(?,?,?,?,?,?,?,'command-decision-v1',?,?,?,?,?,?)`)
   .run(s.company,s.actor,s.family,s.resource,s.action,s.key,s.legacyScope,hash,outcome,outcome==='applied'?1:0,
    outcome==='applied'?JSON.stringify(value):null,status,outcome==='rejected'?'command_rejected_no_effect':null);
  return value;
 });
 // Throw only after COMMIT has persisted the no-effect fence.
 if(rejection)throw rejection;
 return result as T;
}
