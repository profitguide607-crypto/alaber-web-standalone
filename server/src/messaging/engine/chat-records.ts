import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DatabaseService } from '../../database.service';
import { MessagingService } from '../messaging.service';
export const CHAT_RECORD_NOTICE='عذراً، هذه الدردشة محفوظة كسجل لضمان جودة الخدمة، ولا يمكن حذفها لأنها ليست مراسلات شخصية. الدردشة محفوظة لحماية حقوق الطرفين.';
export type ChatActor={user:string;company:string};
@Injectable()
export class ChatRecords {
 readonly events=new EventEmitter();
 constructor(readonly store:DatabaseService,readonly legacy:MessagingService){}
 get db(){return this.store.database;}
 scope(a:ChatActor){return this.legacy.scope(a.user,a.company);}
 member(a:ChatActor,room:string,invite=false){return this.legacy.member(a.user,a.company,room,invite);}
 manager(a:ChatActor){if(!this.scope(a).permissions.includes('companies:manage'))throw new ForbiddenException();}
 atomic<T>(work:()=>T){const name='chat_'+randomUUID().replaceAll('-','');this.db.exec(`SAVEPOINT ${name}`);try{const r=work();this.db.exec(`RELEASE ${name}`);return r;}catch(e){this.db.exec(`ROLLBACK TO ${name};RELEASE ${name}`);throw e;}}
 text(value:unknown,max=4000){if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[\u0000\u202a-\u202e\u2066-\u2069]/u.test(value))throw new BadRequestException('Invalid chat input');return value.trim();}
 audit(a:ChatActor,action:string,subject:string,details:Record<string,unknown>={}){
  const key=process.env.CHAT_AUDIT_HMAC_KEY;if(!key||Buffer.byteLength(key)<32)throw new ServiceUnavailableException('Chat audit key not configured');
  const previous=this.db.prepare('SELECT entry_hash FROM chat_audit ORDER BY seq DESC LIMIT 1').get() as {entry_hash:string}|undefined;
  const id=randomUUID(),createdAt=new Date().toISOString(),data=JSON.stringify({id,company:a.company,actor:a.user,action,subject,details,previous:previous?.entry_hash??'',createdAt});
  const hash=createHmac('sha256',key).update(data).digest('hex');
  this.db.prepare('INSERT INTO chat_audit(id,company_id,actor_id,action,subject_id,details_json,previous_hash,entry_hash,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,a.company,a.user,action,subject,JSON.stringify(details),previous?.entry_hash??'',hash,createdAt);
 }
 denied(a:ChatActor,room:string,message:string,action:string):never{
  this.member(a,room);const exists=this.db.prepare('SELECT 1 FROM message_texts WHERE id=? AND room_id=? AND company_id=?').get(message,room,a.company);if(!exists)throw new ForbiddenException();
  this.audit(a,action,message);throw new ForbiddenException({code:'chat_record_immutable',message:CHAT_RECORD_NOTICE});
 }
 notify(a:ChatActor,room:string,type:string,extra:Record<string,unknown>={}){this.events.emit('change',{company:a.company,room,type,...extra});}
}
