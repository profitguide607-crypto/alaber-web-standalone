import { Injectable, ForbiddenException, NotFoundException, BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AuthService } from '../auth/auth.service';

@Injectable()
export class MessagingService {
 constructor(private readonly store:DatabaseService,private readonly auth:AuthService){}
 private get db(){return this.store.database;}
 private text(value:unknown,max:number){if(typeof value!=='string'||!value.trim()||value.trim().length>max||/[\u0000\u202a-\u202e\u2066-\u2069]/u.test(value))throw new BadRequestException('Invalid message input');return value.trim();}
 scope(user:string,company:string){
  if(process.env.NATIVE_MESSAGING_ENABLED!=='true')throw new ServiceUnavailableException('Messaging not enabled');
  const p=this.auth.profile(user);const grant=p.companyRoles.find(x=>x.companyId===company);
  const access=this.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(user,company);
  if(!grant||!access||!grant.permissions.includes('screen:chat'))throw new ForbiddenException();return grant;
 }
 private managed(user:string,company:string){if(!this.scope(user,company).permissions.includes('companies:manage'))throw new ForbiddenException();}
 member(user:string,company:string,id:string,invite=false){
  this.scope(user,company);
  const row=this.db.prepare(`SELECT r.*,m.state,m.joined_seq FROM message_rooms r JOIN message_members m ON m.room_id=r.id WHERE r.company_id=? AND r.id=? AND m.user_id=?`).get(company,id,user) as {id:string;kind:string;state:string;joined_seq:number}|undefined;
  if(!row||!(row.state==='active'||(invite&&row.state==='invited')))throw new NotFoundException();
  const hasContext=this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_room_context'").get();
  const assistant=hasContext&&this.db.prepare("SELECT 1 FROM chat_room_context WHERE room_id=? AND conversation_type='assistant'").get(id);
  if(assistant&&!this.scope(user,company).permissions.includes('screen:assistant'))throw new ForbiddenException();return row;
 }
 eligible(id:string,company:string){const p=this.auth.profile(id);if(!p.companyRoles.some(x=>x.companyId===company)||!this.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(id,company))throw new ForbiddenException();}
 private tx<T>(work:()=>T){this.db.exec('BEGIN IMMEDIATE');try{const result=work();this.db.exec('COMMIT');return result;}catch(e){this.db.exec('ROLLBACK');throw e;}}
 list(user:string,company:string){this.scope(user,company);return this.db.prepare(`SELECT r.id,r.title,r.kind,m.state,COALESCE(l.label,'') AS label FROM message_rooms r JOIN message_members m ON m.room_id=r.id AND m.user_id=? LEFT JOIN message_labels l ON l.room_id=r.id AND l.company_id=r.company_id AND l.user_id=m.user_id WHERE r.company_id=? AND m.state IN ('active','invited') ORDER BY r.created_at DESC,r.id LIMIT 100`).all(user,company);}
 agents(user:string,company:string){this.scope(user,company);return this.db.prepare(`SELECT a.user_id AS id,a.public_name AS name,a.public_phone AS phone FROM support_agents a JOIN users u ON u.id=a.user_id AND u.status='active' JOIN user_company_access x ON x.user_id=a.user_id AND x.company_id=a.company_id WHERE a.company_id=? AND a.active=1 ORDER BY a.public_name LIMIT 100`).all(company) as {id:string;name:string;phone:string}[];}
 candidates(user:string,company:string){const g=this.scope(user,company);if(!g.permissions.includes('companies:manage'))return this.agents(user,company);return this.db.prepare(`SELECT DISTINCT u.id,u.display_name AS name,'' AS phone FROM users u JOIN user_company_access a ON a.user_id=u.id JOIN user_company_roles r ON r.user_id=u.id AND r.company_id=a.company_id WHERE a.company_id=? AND u.status='active' AND u.id<>? ORDER BY u.display_name LIMIT 100`).all(company,user);}
 create(user:string,company:string,input:{title?:unknown;kind?:unknown;invitees?:unknown}){
  const grant=this.scope(user,company);const title=this.text(input.title,80),kind=this.text(input.kind,10);
  if(!['group','direct','support'].includes(kind)||!Array.isArray(input.invitees)||input.invitees.length<1||input.invitees.length>30||input.invitees.some(x=>typeof x!=='string')||new Set(input.invitees).size!==input.invitees.length||input.invitees.includes(user))throw new BadRequestException();
  const ids=input.invitees as string[],manage=grant.permissions.includes('companies:manage');if(kind!=='group'&&ids.length!==1)throw new BadRequestException();
  const agents=this.agents(user,company);const allowedContact=(id:string)=>{try{return !!this.db.prepare("SELECT 1 FROM chat_contacts WHERE company_id=? AND state='accepted' AND ((user_id=? AND contact_id=?) OR (user_id=? AND contact_id=?))").get(company,user,id,id,user);}catch{return false;}};if((kind==='group'&&!manage)||((kind==='support'||!manage)&&ids.some(id=>!agents.some(a=>a.id===id)&&!(kind==='direct'&&allowedContact(id)))))throw new ForbiddenException();
  for(const id of ids)this.eligible(id,company);
  const count=this.db.prepare(`SELECT count(*) AS n FROM message_members m JOIN message_rooms r ON r.id=m.room_id WHERE r.company_id=? AND m.user_id=? AND m.state IN ('active','invited')`).get(company,user) as {n:number};if(count.n>=100)throw new BadRequestException('Inbox limit');
  return this.tx(()=>{const id=randomUUID();this.db.prepare('INSERT INTO message_rooms(id,company_id,title,kind,owner_id) VALUES(?,?,?,?,?)').run(id,company,title,kind,user);
   const seq=Number((this.db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM message_texts').get() as {n:number}).n);
   for(const member of [user,...ids])this.db.prepare('INSERT INTO message_members(room_id,user_id,state,joined_seq) VALUES(?,?,?,?)').run(id,member,member===user||kind==='support'?'active':'invited',seq);
   return {id};});
 }
 accept(user:string,company:string,id:string){return this.tx(()=>{this.member(user,company,id,true);this.db.prepare(`UPDATE message_members SET state='active',joined_seq=(SELECT COALESCE(MAX(seq),0) FROM message_texts) WHERE room_id=? AND user_id=? AND state='invited'`).run(id,user);return {accepted:true};});}
 leave(user:string,company:string,id:string){this.member(user,company,id,true);this.db.prepare(`UPDATE message_members SET state='left' WHERE room_id=? AND user_id=?`).run(id,user);return {left:true};}
 messages(user:string,company:string,id:string,after=0){const m=this.member(user,company,id);if(!Number.isSafeInteger(after)||after<0)throw new BadRequestException();return this.db.prepare(`SELECT t.id,t.sender_id AS sender,u.display_name AS sender_name,t.body,t.created_at,t.seq FROM message_texts t JOIN users u ON u.id=t.sender_id WHERE t.company_id=? AND t.room_id=? AND t.seq>? ORDER BY t.seq DESC LIMIT 100`).all(company,id,Math.max(after,m.joined_seq)).reverse();}
 send(user:string,company:string,id:string,input:{body?:unknown;nonce?:unknown}){
  this.member(user,company,id);const body=this.text(input.body,4000),nonce=this.text(input.nonce,80);
  const prior=this.db.prepare('SELECT id,body FROM message_texts WHERE room_id=? AND sender_id=? AND nonce=?').get(id,user,nonce) as {id:string;body:string}|undefined;
  if(prior){if(prior.body!==body)throw new ConflictException('Request key reused');return {id:prior.id,stored:true};}
  const n=this.db.prepare(`SELECT count(*) AS n FROM message_texts WHERE company_id=? AND sender_id=? AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute')`).get(company,user) as {n:number};if(n.n>=30)throw new BadRequestException('Slow down');
  const key=randomUUID();this.db.prepare('INSERT INTO message_texts(id,room_id,company_id,sender_id,body,nonce) VALUES(?,?,?,?,?,?)').run(key,id,company,user,body,nonce);return {id:key,stored:true};
 }
 label(user:string,company:string,id:string,value:unknown){this.member(user,company,id,true);const label=value===''?'':this.text(value,32);this.db.prepare('INSERT INTO message_labels(company_id,room_id,user_id,label) VALUES(?,?,?,?) ON CONFLICT(company_id,room_id,user_id) DO UPDATE SET label=excluded.label').run(company,id,user,label);return {saved:true};}
 enroll(user:string,company:string,id:string,input:{name?:unknown;phone?:unknown;active?:unknown}){this.managed(user,company);this.eligible(id,company);const name=this.text(input.name,80),phone=input.phone===''?'':this.text(input.phone,17);if(phone&&!/^\+?[0-9]{7,16}$/.test(phone)||typeof input.active!=='boolean')throw new BadRequestException();this.db.prepare('INSERT INTO support_agents(company_id,user_id,public_name,public_phone,active,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(company_id,user_id) DO UPDATE SET public_name=excluded.public_name,public_phone=excluded.public_phone,active=excluded.active,updated_by=excluded.updated_by').run(company,id,name,phone,input.active?1:0,user);return {saved:true};}
}
