import { BadRequestException, Injectable } from '@nestjs/common';
import { ChatActor,ChatRecords } from './chat-records';
@Injectable()
export class ChatBusinessService {
 constructor(private readonly r:ChatRecords){}
 settings(a:ChatActor,input?:Record<string,unknown>){this.r.manager(a);
  if(input){const greeting=typeof input.greeting==='string'?input.greeting.trim():'',away=typeof input.away==='string'?input.away.trim():'';
   if(greeting.length>1000||away.length>1000)throw new BadRequestException();
   const timezone=this.r.text(input.timezone??'UTC',80);try{new Intl.DateTimeFormat('en',{timeZone:timezone});}catch{throw new BadRequestException();}
   const open=Number(input.opening_hour??0),close=Number(input.closing_hour??23);if(!Number.isInteger(open)||!Number.isInteger(close)||open<0||open>23||close<0||close>23)throw new BadRequestException();
   const quick=input.quick_replies??{};if(typeof quick!=='object'||quick===null||Array.isArray(quick)||Object.entries(quick).length>30)throw new BadRequestException();for(const [key,value] of Object.entries(quick))if(!/^\/[\p{L}\p{N}_]{1,20}$/u.test(key)||typeof value!=='string'||!value.trim()||value.length>1000)throw new BadRequestException();
   this.r.atomic(()=>{this.r.db.prepare('INSERT INTO chat_business_settings(company_id,greeting,away,timezone,opening_hour,closing_hour,quick_replies_json,updated_by) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET greeting=excluded.greeting,away=excluded.away,timezone=excluded.timezone,opening_hour=excluded.opening_hour,closing_hour=excluded.closing_hour,quick_replies_json=excluded.quick_replies_json,updated_by=excluded.updated_by').run(a.company,greeting,away,timezone,open,close,JSON.stringify(quick),a.user);this.r.audit(a,'business.settings','company');});}
  return this.r.db.prepare('SELECT greeting,away,timezone,opening_hour,closing_hour,quick_replies_json FROM chat_business_settings WHERE company_id=?').get(a.company)??{greeting:'',away:'',timezone:'UTC',opening_hour:0,closing_hour:23,quick_replies_json:'{}'};
 }
 quick(a:ChatActor){this.r.scope(a);const agent=this.r.db.prepare('SELECT 1 FROM support_agents WHERE company_id=? AND user_id=? AND active=1').get(a.company,a.user);if(!agent)this.r.manager(a);const row=this.r.db.prepare('SELECT quick_replies_json FROM chat_business_settings WHERE company_id=?').get(a.company) as {quick_replies_json:string}|undefined;return row?JSON.parse(row.quick_replies_json):{};}
 transfer(a:ChatActor,room:string,target:string){this.r.member(a,room);this.r.manager(a);const agent=this.r.legacy.agents(a.user,a.company).find(p=>p.id===target);if(!agent)throw new BadRequestException('Published agent required');this.r.legacy.eligible(target,a.company);
  this.r.atomic(()=>{this.r.db.prepare("INSERT INTO message_members(room_id,user_id,state,joined_seq) VALUES(?,?,'active',0) ON CONFLICT(room_id,user_id) DO UPDATE SET state='active',joined_seq=0").run(room,target);this.r.audit(a,'conversation.transferred_with_history',room,{target});});this.r.notify(a,room,'transfer');return {transferred:true,history_access_granted:true};}
 contact(a:ChatActor,target:string,accept:boolean){this.r.scope(a);if(target===a.user)throw new BadRequestException();this.r.legacy.eligible(target,a.company);
  if(accept){const result=this.r.db.prepare("UPDATE chat_contacts SET state='accepted' WHERE company_id=? AND user_id=? AND contact_id=? AND state='invited'").run(a.company,target,a.user);if(!result.changes)throw new BadRequestException();}
  else this.r.db.prepare("INSERT OR IGNORE INTO chat_contacts(company_id,user_id,contact_id,state) VALUES(?,?,?,'invited')").run(a.company,a.user,target);
  this.r.audit(a,accept?'contact.accepted':'contact.invited',target);return {saved:true};
 }
 contacts(a:ChatActor){this.r.scope(a);return this.r.db.prepare(`SELECT CASE WHEN c.user_id=? THEN c.contact_id ELSE c.user_id END AS id,u.display_name AS name,c.state,c.user_id AS invited_by FROM chat_contacts c JOIN users u ON u.id=CASE WHEN c.user_id=? THEN c.contact_id ELSE c.user_id END WHERE c.company_id=? AND (c.user_id=? OR c.contact_id=?) AND u.status='active' LIMIT 100`).all(a.user,a.user,a.company,a.user,a.user);}
}
