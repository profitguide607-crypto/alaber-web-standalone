import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID,createHash } from 'node:crypto';
import { CatalogService } from '../../catalog/catalog.service';
import { ChatActor,ChatRecords } from './chat-records';
type RichInput={body?:unknown;nonce?:unknown;message_type?:unknown;reply_to_id?:unknown;forwarded_from_id?:unknown;payload?:unknown;media_id?:unknown};
const THEMES=['rose','white','mint','sand','sky','dark'];
@Injectable()
export class ChatEngineService {
 constructor(readonly r:ChatRecords){}
 get db(){return this.r.db;}
 list(a:ChatActor,before?:string){
  this.r.scope(a);const cursor=before??'9999';if(cursor.length>128)throw new BadRequestException();
  return this.db.prepare(`SELECT r.id,r.title,COALESCE((SELECT conversation_type FROM chat_room_context c WHERE c.room_id=r.id),r.kind) AS kind,m.state,COALESCE(l.label,'') AS label,
   COALESCE(p.pinned,0) AS pinned,COALESCE(p.archived,0) AS archived,COALESCE(p.hidden,0) AS hidden,
   (SELECT count(*) FROM chat_message_recipients x JOIN message_texts t ON t.id=x.message_id WHERE t.room_id=r.id AND x.receiver_id=? AND x.read_at IS NULL AND t.seq>m.joined_seq) AS unread_count,
   (SELECT body FROM message_texts t WHERE t.room_id=r.id AND t.seq>m.joined_seq ORDER BY seq DESC LIMIT 1) AS last_message,
   r.created_at FROM message_rooms r JOIN message_members m ON m.room_id=r.id AND m.user_id=?
   LEFT JOIN chat_user_preferences p ON p.company_id=r.company_id AND p.user_id=m.user_id AND p.room_id=r.id
   LEFT JOIN message_labels l ON l.company_id=r.company_id AND l.user_id=m.user_id AND l.room_id=r.id
   WHERE r.company_id=? AND m.state IN('active','invited') AND r.created_at<? ORDER BY COALESCE(p.pinned,0) DESC,r.created_at DESC,r.id DESC LIMIT 50`).all(a.user,a.user,a.company,cursor);
 }
 send(a:ChatActor,room:string,input:RichInput){
  this.r.member(a,room);const body=this.r.text(input.body),nonce=this.r.text(input.nonce,80),kind=input.message_type??'text';
  if(!['text','image','voice','video','file','product_card','location','contact'].includes(String(kind)))throw new BadRequestException();
  const payload=this.payload(a,room,kind,input.payload),reply=input.reply_to_id==null?null:this.visible(a,room,String(input.reply_to_id));
  const forwarded=input.forwarded_from_id==null?null:this.forwardSource(a,String(input.forwarded_from_id));if(forwarded){const source=this.db.prepare('SELECT body FROM message_texts WHERE id=?').get(forwarded) as {body:string};if(source.body!==body||kind!=='text')throw new BadRequestException('Forward must preserve the original text');}
  let media:string|null=null;
  if(['image','voice','video','file'].includes(String(kind))){
   const upload=this.db.prepare("SELECT * FROM chat_uploads WHERE id=? AND company_id=? AND room_id=? AND uploader_id=? AND state='verified'").get(String(input.media_id),a.company,room,a.user) as {object_key:string;mime:string}|undefined;
   if(!upload||!(String(kind)==='image'?upload.mime.startsWith('image/'):String(kind)==='voice'?upload.mime.startsWith('audio/'):String(kind)==='video'?upload.mime.startsWith('video/'):upload.mime==='application/pdf'))throw new BadRequestException('Verified media required');media=upload.object_key;
  }
  const digest=createHash('sha256').update(JSON.stringify({body,kind,payload,reply,forwarded,media})).digest('hex');
  const prior=this.db.prepare('SELECT t.id,p.payload_json FROM message_texts t LEFT JOIN chat_message_payloads p ON p.message_id=t.id WHERE room_id=? AND sender_id=? AND nonce=?').get(room,a.user,nonce) as {id:string;payload_json:string|null}|undefined;
  if(prior){if(!prior.payload_json||JSON.parse(prior.payload_json)._request_hash!==digest)throw new BadRequestException('Nonce conflict');return {id:prior.id,stored:true};}
  const result=this.r.atomic(()=>{
   const saved=this.r.legacy.send(a.user,a.company,room,{body,nonce}),senderType=a.user.startsWith('guest-user-chat-assistant-')?'assistant':(this.r.scope(a).permissions.includes('companies:manage')||!!this.db.prepare('SELECT 1 FROM support_agents WHERE company_id=? AND user_id=? AND active=1').get(a.company,a.user))?'admin':'customer';
   this.db.prepare('INSERT INTO chat_message_payloads(message_id,sender_type,message_type,media_key,reply_to_id,forwarded_from_id,payload_json) VALUES(?,?,?,?,?,?,?)').run(saved.id,senderType,String(kind),media,reply,forwarded,JSON.stringify({...payload,_request_hash:digest}));
   const recipients=this.db.prepare("SELECT user_id FROM message_members WHERE room_id=? AND state='active' AND user_id<>?").all(room,a.user) as {user_id:string}[];
   for(const {user_id} of recipients){this.db.prepare('INSERT INTO chat_message_recipients(message_id,receiver_id) VALUES(?,?)').run(saved.id,user_id);this.db.prepare('INSERT INTO chat_notification_outbox(id,company_id,room_id,message_id,receiver_id,created_at) VALUES(?,?,?,?,?,?)').run(randomUUID(),a.company,room,saved.id,user_id,Date.now());}
   this.r.audit(a,'message.created',saved.id,{room,kind,content_sha256:digest});return saved;
  });this.r.notify(a,room,'message',{message_id:result.id,sender_id:a.user,preview:body.slice(0,30)});return result;
 }
 visible(a:ChatActor,room:string,id:string){const m=this.r.member(a,room);if(!this.db.prepare('SELECT 1 FROM message_texts WHERE id=? AND room_id=? AND company_id=? AND seq>?').get(id,room,a.company,m.joined_seq))throw new NotFoundException();return id;}
 private forwardSource(a:ChatActor,id:string){const source=this.db.prepare('SELECT room_id FROM message_texts WHERE id=? AND company_id=?').get(id,a.company) as {room_id:string}|undefined;if(!source)throw new NotFoundException();return this.visible(a,source.room_id,id);}
 private payload(a:ChatActor,room:string,kind:unknown,value:unknown):Record<string,unknown>{
  if(value==null)return {};if(typeof value!=='object'||Array.isArray(value)||JSON.stringify(value).length>8192)throw new BadRequestException();const p=value as Record<string,unknown>;
  if(kind==='location'){if(typeof p.latitude!=='number'||typeof p.longitude!=='number'||!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude)||Math.abs(p.latitude)>90||Math.abs(p.longitude)>180)throw new BadRequestException();return {latitude:p.latitude,longitude:p.longitude};}
  if(kind==='contact')return {name:this.r.text(p.name,80),phone:this.phone(p.phone)};
  if(kind==='product_card'){const id=this.r.text(p.product_id,128);const product=new CatalogService(this.r.store).product(id,{companyId:a.company}) as unknown as Record<string,unknown>;return {product_id:String(product.id),name:String(product.name_ar)};}
  if(kind==='voice'){const waves=p.waveform;if(!Array.isArray(waves)||waves.length>96||waves.some(x=>typeof x!=='number'||!Number.isFinite(x)||x<0||x>1))throw new BadRequestException();return {waveform:waves,mime:p.mime==='audio/wav'?'audio/wav':'audio/webm'};}
  if(Object.keys(p).length)throw new BadRequestException('Unexpected payload');return {};
 }
 phone(v:unknown){const value=this.r.text(v,16);if(!/^\+[1-9][0-9]{7,14}$/.test(value))throw new BadRequestException('E164 required');return value;}
 messages(a:ChatActor,room:string,before=Number.MAX_SAFE_INTEGER,search=''):Record<string,unknown>[]{
  const m=this.r.member(a,room);if(!Number.isSafeInteger(before)||before<0||search.length>100)throw new BadRequestException();
  const rows=this.db.prepare(`SELECT v.*,t.seq,t.sender_id AS sender,t.body,u.display_name AS sender_name,p.payload_json,p.media_key,p.forwarded_from_id,
   (SELECT json_group_array(receiver_id) FROM chat_message_recipients x WHERE x.message_id=t.id) AS receiver_ids,
   (SELECT json_group_array(json_object('user',x.user_id,'emoji',x.emoji)) FROM chat_reactions x WHERE x.message_id=t.id) AS reactions
   FROM message_texts t JOIN chat_messages v ON v.id=t.id JOIN users u ON u.id=t.sender_id LEFT JOIN chat_message_payloads p ON p.message_id=t.id
   WHERE t.room_id=? AND t.company_id=? AND t.seq>? AND t.seq<? AND instr(lower(t.body),lower(?))>0 ORDER BY t.seq DESC LIMIT 50`).all(room,a.company,m.joined_seq,before,search) as Record<string,unknown>[];
  return rows.reverse().map(row=>{const payload=JSON.parse(String(row.payload_json??'{}'));delete payload._request_hash;const {media_key,media_url,payload_json,...safe}=row;return {...safe,payload,media_available:!!media_key,receiver_ids:JSON.parse(String(row.receiver_ids??'[]')),reactions:JSON.parse(String(row.reactions??'[]'))};});
 }
 receipt(a:ChatActor,room:string,ids:string[],read:boolean){if(!Array.isArray(ids)||ids.length>100)throw new BadRequestException();this.r.member(a,room);
  let changed=0;this.r.atomic(()=>{for(const id of ids){this.visible(a,room,id);changed+=Number(this.db.prepare(`UPDATE chat_message_recipients SET delivered_at=COALESCE(delivered_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')),read_at=CASE WHEN ?=1 THEN COALESCE(read_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ELSE read_at END WHERE message_id=? AND receiver_id=? AND (delivered_at IS NULL OR (?=1 AND read_at IS NULL))`).run(read?1:0,id,a.user,read?1:0).changes);}});if(changed)this.r.notify(a,room,'receipt');return {acknowledged:true};}
 react(a:ChatActor,room:string,id:string,emoji:unknown){this.visible(a,room,id);if(!['❤️','👍','😂','🙏','😮','😢'].includes(String(emoji)))throw new BadRequestException();this.r.atomic(()=>{this.db.prepare('INSERT OR IGNORE INTO chat_reactions(id,message_id,user_id,emoji) VALUES(?,?,?,?)').run(randomUUID(),id,a.user,String(emoji));this.r.audit(a,'message.reacted',id,{emoji});});this.r.notify(a,room,'reaction');return {saved:true};}
 preferences(a:ChatActor,room:string,input?:Record<string,unknown>){if(room)this.r.member(a,room,true);else this.r.scope(a);
  if(input){const allowed=['theme','muted','sound','pinned','archived','hidden'];if(Object.keys(input).some(k=>!allowed.includes(k)))throw new BadRequestException();if(input.theme!==undefined&&!THEMES.includes(String(input.theme)))throw new BadRequestException();for(const k of allowed.slice(1))if(input[k]!==undefined&&typeof input[k]!=='boolean')throw new BadRequestException();if(input.hidden===true)this.r.manager(a);
   this.r.atomic(()=>{this.db.prepare('INSERT OR IGNORE INTO chat_user_preferences(company_id,user_id,room_id) VALUES(?,?,?)').run(a.company,a.user,room);for(const [key,value] of Object.entries(input))this.db.prepare(`UPDATE chat_user_preferences SET ${key}=? WHERE company_id=? AND user_id=? AND room_id=?`).run(typeof value==='boolean'?(value?1:0):String(value),a.company,a.user,room);this.r.audit(a,'preferences.updated',room||'global',input);});}
  return this.db.prepare('SELECT theme,muted,sound,pinned,archived,hidden FROM chat_user_preferences WHERE company_id=? AND user_id=? AND room_id=?').get(a.company,a.user,room)??{theme:'rose',muted:0,sound:1,pinned:0,archived:0,hidden:0};
 }
 context(a:ChatActor,room:string,input?:Record<string,unknown>){this.r.member(a,room);if(input){const screen=this.r.text(input.screen_name??'المتجر',80),pid=input.product_id==null?null:this.r.text(input.product_id,128);this.db.prepare('INSERT INTO chat_room_context(room_id,screen_name,product_id,merchant_id,customer_type) VALUES(?,?,?,?,?) ON CONFLICT(room_id) DO NOTHING').run(room,screen,pid,a.company,'customer');}return this.db.prepare('SELECT screen_name,product_id,merchant_id,customer_type FROM chat_room_context WHERE room_id=?').get(room)??{screen_name:'',product_id:null,merchant_id:a.company,customer_type:'customer'};}
 summary(a:ChatActor,room:string){const rows=this.messages(a,room).filter(r=>r.message_type==='text');const words=rows.map(r=>String(r.body)).join(' ');const topics=[['شحن','الشحن'],['دفع','الدفع'],['سعر','سعر المنتج']].filter(([word])=>words.includes(word)).map(([,name])=>name);return {summary:`ملخص آلي محدود لآخر ${rows.length} رسالة مرئية: ${topics.length?topics.join('، '):'محادثة خدمة عملاء'}. لا يُثبت حل المشكلة أو سدادًا أو موافقة.`,suggestion:topics.includes('الشحن')?'أراجع فئة التوصيل المعتمدة وعنوانك ثم أوضح الرسوم.':'شكرًا لتواصلك. أراجع طلبك وأوافيك بالمعلومة المعتمدة.',requires_employee_send:true};}
}
