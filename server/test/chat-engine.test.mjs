import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { nativeMessagingMigration } from '../dist/migrations/070_native_messaging.js';
import { chatEngineMigration } from '../dist/migrations/071_chat_engine.js';
import { MessagingService } from '../dist/messaging/messaging.service.js';
import { ChatRecords, CHAT_RECORD_NOTICE } from '../dist/messaging/engine/chat-records.js';
import { ChatEngineService } from '../dist/messaging/engine/chat-engine.service.js';
import { ChatMediaService } from '../dist/messaging/engine/chat-media.service.js';
import { ChatBusinessService } from '../dist/messaging/engine/chat-business.service.js';

// Chat-only isolated fixtures. No commercial transactions, accounting or live DB.
function fixture(){
 process.env.NATIVE_MESSAGING_ENABLED='true';process.env.CHAT_AUDIT_HMAC_KEY='unit-test-only-'.repeat(4);
 const db=new DatabaseSync(':memory:');db.exec(`PRAGMA foreign_keys=ON;CREATE TABLE users(id TEXT PRIMARY KEY,display_name TEXT,status TEXT);CREATE TABLE companies(id TEXT PRIMARY KEY);CREATE TABLE user_company_access(user_id TEXT,company_id TEXT);CREATE TABLE user_company_roles(user_id TEXT,company_id TEXT);`);db.exec(nativeMessagingMigration);db.exec(chatEngineMigration);
 for(const c of ['a','b'])db.prepare('INSERT INTO companies VALUES(?)').run(c);
 for(const [u,c] of [['owner','a'],['alice','a'],['agent','a'],['other','a'],['foreign','b']]){db.prepare("INSERT INTO users VALUES(?,?,'active')").run(u,u);db.prepare('INSERT INTO user_company_access VALUES(?,?)').run(u,c);db.prepare('INSERT INTO user_company_roles VALUES(?,?)').run(u,c);}
 const auth={profile(user){const row=db.prepare("SELECT * FROM users WHERE id=? AND status='active'").get(user);if(!row)throw Error('Inactive');return {user:row,companyRoles:db.prepare('SELECT company_id FROM user_company_roles WHERE user_id=?').all(user).map(r=>({companyId:r.company_id,permissions:user==='owner'?['catalog:read','screen:chat','screen:assistant','companies:manage']:['catalog:read','screen:chat','screen:assistant']}))};}};
 const store={database:db},legacy=new MessagingService(store,auth),records=new ChatRecords(store,legacy),engine=new ChatEngineService(records),business=new ChatBusinessService(records),media=new ChatMediaService(records);
 legacy.enroll('owner','a','agent',{name:'Service',phone:'',active:true});
 const {id:room}=legacy.create('alice','a',{title:'Help',kind:'support',invitees:['agent']});
 return {db,legacy,records,engine,business,media,room,a:{user:'alice',company:'a'},agent:{user:'agent',company:'a'},owner:{user:'owner',company:'a'},close(){db.close();}};
}
function run(name,work){test(name,()=>{const f=fixture();try{work(f);}finally{f.close();}});}
run('canonical message fields are immutable and archived forever',f=>{
 const sent=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});const m=f.engine.messages(f.agent,f.room)[0];assert.equal(m.is_archived,1);assert.equal(m.is_deleted,0);assert.equal(m.sender,'alice');assert.deepEqual(m.receiver_ids,['agent']);assert.equal(m.status,'sent');
 for(const sql of ["UPDATE message_texts SET body='changed'",'DELETE FROM message_texts','DELETE FROM chat_message_payloads','UPDATE chat_message_payloads SET is_deleted=1'])assert.throws(()=>f.db.exec(sql),/immutable/);
 assert.equal(f.db.prepare('SELECT body FROM message_texts WHERE id=?').get(sent.id).body,'Hello');
});
run('delete and edit API attempts preserve content and create append-only audit',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});
 for(const action of ['message.delete.denied','message.edit.denied'])assert.throws(()=>f.records.denied(f.a,f.room,id,action),e=>e.getResponse().message===CHAT_RECORD_NOTICE);
 assert.equal(f.db.prepare("SELECT count(*) n FROM chat_audit WHERE action LIKE 'message.%.denied'").get().n,2);assert.throws(()=>f.db.exec('DELETE FROM chat_audit'),/immutable/);
});
run('no audit key means no partial message or receipt persisted',f=>{
 delete process.env.CHAT_AUDIT_HMAC_KEY;assert.throws(()=>f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'}));assert.equal(f.db.prepare('SELECT count(*) n FROM message_texts').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM chat_message_recipients').get().n,0);
});
run('same nonce is idempotent; payload mutation is rejected',f=>{
 const one=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});assert.equal(f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'}).id,one.id);assert.throws(()=>f.engine.send(f.a,f.room,{body:'Changed',nonce:'one'}));assert.equal(f.db.prepare('SELECT count(*) n FROM message_texts').get().n,1);
});
run('sent delivered and read follow actual recipient acknowledgments only',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});f.engine.receipt(f.a,f.room,[id],true);assert.equal(f.engine.messages(f.a,f.room)[0].status,'sent');
 f.engine.receipt(f.agent,f.room,[id],false);assert.equal(f.engine.messages(f.a,f.room)[0].status,'delivered');f.engine.receipt(f.agent,f.room,[id],true);assert.equal(f.engine.messages(f.a,f.room)[0].status,'read');
 assert.throws(()=>f.db.exec('UPDATE chat_message_recipients SET read_at=NULL'),/monotonic/);
});
run('duplicate read acknowledgment emits no feedback event',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});let events=0;f.records.events.on('change',()=>events++);f.engine.receipt(f.agent,f.room,[id],true);f.engine.receipt(f.agent,f.room,[id],true);assert.equal(events,1);
});
run('unread counters decrease only for the appropriate recipient',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});assert.equal(f.engine.list(f.agent)[0].unread_count,1);assert.equal(f.engine.list(f.a)[0].unread_count,0);f.engine.receipt(f.agent,f.room,[id],true);assert.equal(f.engine.list(f.agent)[0].unread_count,0);
});
run('tenant and membership guards reject guessed room and message IDs',f=>{
 f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});for(const a of [{user:'foreign',company:'a'},{user:'other',company:'a'},{user:'alice',company:'b'}])assert.throws(()=>f.engine.messages(a,f.room));
 f.db.prepare('DELETE FROM user_company_access WHERE user_id=?').run('alice');assert.throws(()=>f.engine.send(f.a,f.room,{body:'X',nonce:'two'}));
});
run('reply references cannot quote a private or prejoin message',f=>{
 const privateRoom=f.legacy.create('owner','a',{title:'Private',kind:'support',invitees:['agent']}).id;const {id}=f.engine.send(f.owner,privateRoom,{body:'Private',nonce:'private'});assert.throws(()=>f.engine.send(f.a,f.room,{body:'Reply',nonce:'reply',reply_to_id:id}));
});
run('reactions are controlled values, deduplicated and scoped',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Hello',nonce:'one'});f.engine.react(f.agent,f.room,id,'👍');f.engine.react(f.agent,f.room,id,'👍');assert.equal(f.engine.messages(f.a,f.room)[0].reactions.length,1);assert.throws(()=>f.engine.react(f.a,f.room,id,'<script>'));assert.throws(()=>f.engine.react({user:'other',company:'a'},f.room,id,'👍'));
});
run('customer cannot hide records; archive/theme preferences are private',f=>{
 assert.throws(()=>f.engine.preferences(f.a,f.room,{hidden:true}));f.engine.preferences(f.a,f.room,{theme:'mint',archived:true});assert.equal(f.engine.preferences(f.a,f.room).theme,'mint');assert.equal(f.engine.preferences(f.agent,f.room).theme,'rose');assert.throws(()=>f.engine.preferences(f.a,f.room,{theme:'javascript:alert(1)'}));assert.throws(()=>f.engine.preferences(f.a,f.room,{body:'overwrite'}));
});
run('search is bound SQL and returns only member-visible messages',f=>{
 f.engine.send(f.a,f.room,{body:'Shipping',nonce:'one'});assert.equal(f.engine.messages(f.agent,f.room,undefined,'Shipping').length,1);assert.equal(f.engine.messages(f.agent,f.room,undefined,"' OR 1=1--").length,0);assert.throws(()=>f.engine.messages(f.agent,f.room,-1));
});
run('forward preserves original content and requires source and destination membership',f=>{
 const {id}=f.engine.send(f.a,f.room,{body:'Original',nonce:'one'});assert.throws(()=>f.engine.send(f.a,f.room,{body:'Forgery',nonce:'forged',forwarded_from_id:id}));f.engine.send(f.a,f.room,{body:'Original',nonce:'forward',forwarded_from_id:id});assert.equal(f.engine.messages(f.a,f.room)[1].forwarded_from_id,id);
});
run('unconfigured cloud media fails closed and DB stores no binary',f=>{
 assert.equal(f.media.storage().provider,'local');for(const [mime,bytes,ok] of [['image/jpeg',Buffer.from([255,216,255,0]),true],['application/pdf',Buffer.from('%PDF-1.7'),true],['image/png',Buffer.from('<script>'),false]])assert.equal(f.media.magic(mime,bytes),ok);assert.equal(f.db.prepare('SELECT count(*) n FROM chat_uploads').get().n,0);
});
run('context merchant and customer type come from authority not untrusted input',f=>{
 const context=f.engine.context(f.a,f.room,{screen_name:'Product',merchant_id:'b',customer_type:'admin'});assert.equal(context.merchant_id,'a');assert.equal(context.customer_type,'customer');
});
run('business settings validate hours/timezone/commands and do not execute commands',f=>{
 assert.throws(()=>f.business.settings(f.a,{}));f.business.settings(f.owner,{greeting:'Welcome',away:'Closed',timezone:'Asia/Aden',opening_hour:8,closing_hour:20,quick_replies:{'/شحن':'Fees from approved categories'}});assert.equal(f.business.quick(f.agent)['/شحن'],'Fees from approved categories');assert.throws(()=>f.business.settings(f.owner,{timezone:'invalid',opening_hour:99}));
});
run('customer-to-customer conversations require mutual contact consent',f=>{
 f.business.contact(f.a,'other',false);assert.throws(()=>f.legacy.create('alice','a',{title:'Contact',kind:'direct',invitees:['other']}));f.business.contact({user:'other',company:'a'},'alice',true);assert.ok(f.legacy.create('alice','a',{title:'Contact',kind:'direct',invitees:['other']}).id);
});
run('archive does not delete canonical messages',f=>{
 f.engine.send(f.a,f.room,{body:'Keep',nonce:'one'});f.engine.preferences(f.a,f.room,{archived:true});assert.equal(f.engine.messages(f.a,f.room).length,1);assert.equal(f.engine.list(f.a)[0].archived,1);
});


test('real WebSocket uses one-use tickets, authenticated scope and revocation',async()=>{
 const {createServer}=await import('node:http');const {once}=await import('node:events');const {WebSocket}=await import('ws');
 const {ChatSocketService}=await import('../dist/messaging/engine/chat-socket.service.js');
 const f=fixture(),server=createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 process.env.CHAT_ALLOWED_ORIGINS='https://accepted.example';let revoked=false;
 const auth={verifyAccess(token){if(token!=='valid'||revoked)throw Error('revoked');return {sub:'alice'};}};
 const sockets=new ChatSocketService({httpAdapter:{getHttpServer:()=>server}},auth,f.records);sockets.onApplicationBootstrap();
 const base=`ws://127.0.0.1:${server.address().port}/v1/chat/socket`;
 function next(ws,type){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off('message',read);reject(Error('Event timeout '+type));},2500);const read=(raw)=>{const data=JSON.parse(raw.toString());if(data.type===type){clearTimeout(timer);ws.off('message',read);resolve(data);}};ws.on('message',read);});}
 let ws;
 try{
  const {ticket}=sockets.ticket(f.a,'valid');ws=new WebSocket(base+'?ticket='+encodeURIComponent(ticket),{origin:'https://accepted.example'});const ready=next(ws,'ready');await once(ws,'open');await ready;
  const subscribed=next(ws,'subscribed');ws.send(JSON.stringify({type:'subscribe',room:f.room}));await subscribed;
  const message=next(ws,'message');f.records.notify(f.a,f.room,'message',{message_id:'event-only-no-body'});assert.equal((await message).message_id,'event-only-no-body');
  const reused=new WebSocket(base+'?ticket='+encodeURIComponent(ticket),{origin:'https://accepted.example'});reused.on('error',()=>{});await new Promise(resolve=>reused.once('close',resolve));assert.notEqual(reused.readyState,WebSocket.OPEN);
  const invalid=sockets.ticket(f.a,'valid').ticket;const hostile=new WebSocket(base+'?ticket='+invalid,{origin:'https://hostile.example'});hostile.on('error',()=>{});await new Promise(resolve=>hostile.once('close',resolve));assert.notEqual(hostile.readyState,WebSocket.OPEN);
  const closed=once(ws,'close');revoked=true;f.records.notify(f.a,f.room,'message');await closed;
 }finally{ws?.terminate();sockets.onModuleDestroy();await new Promise(resolve=>server.close(resolve));f.close();}
});


test('local OTP: six digits, encrypted storage, expiry and previous-device revocation',async()=>{
 const {chatLocalMigration}=await import('../dist/migrations/072_chat_local.js');const {LocalOtpProvider}=await import('../dist/messaging/engine/providers/local-providers.js');const {ChatLocalIdentity}=await import('../dist/messaging/engine/chat-local-identity.js');
 const f=fixture();try{
 f.db.exec("ALTER TABLE companies ADD COLUMN is_active INTEGER DEFAULT 1;ALTER TABLE users ADD COLUMN email TEXT;ALTER TABLE users ADD COLUMN password_hash TEXT;ALTER TABLE user_company_roles ADD COLUMN role_id TEXT;CREATE TABLE roles(id TEXT PRIMARY KEY,code TEXT,name TEXT,is_system INTEGER);CREATE TABLE permissions(id TEXT PRIMARY KEY,code TEXT);CREATE TABLE role_permissions(role_id TEXT,permission_id TEXT);INSERT INTO permissions VALUES('read','catalog:read');");f.db.exec(chatLocalMigration);
 const provider=new LocalOtpProvider();const identity=new ChatLocalIdentity(f.records,provider,{verifyAccess(){throw Error('No non-chat token');}});
 const first=identity.challenge('a',{phone:'+12345678901',name:'Local visitor',device:'device-first'});assert.equal(first.code,undefined);
 const record=f.db.prepare('SELECT * FROM chat_local_otp WHERE id=?').get(first.challenge_id);const code=provider.unseal(record.code_cipher);assert.match(code,/^\d{6}$/);assert.notEqual(record.code_cipher,code);assert.ok(record.expires_at-Date.now()<=300000);
 const session=identity.verify('a',{challenge_id:first.challenge_id,device:'device-first',code});assert.equal(identity.verifyToken(session.access_token).sub,session.user_id);
 const second=identity.challenge('a',{phone:'+12345678901',name:'Local visitor',device:'device-second'});const code2=provider.unseal(f.db.prepare('SELECT code_cipher FROM chat_local_otp WHERE id=?').get(second.challenge_id).code_cipher);const newSession=identity.verify('a',{challenge_id:second.challenge_id,device:'device-second',code:code2});assert.throws(()=>identity.verifyToken(session.access_token));assert.equal(identity.verifyToken(newSession.access_token).sub,session.user_id);
 const expired=identity.challenge('a',{phone:'+12345678902',name:'Another visitor',device:'device-third'});f.db.prepare('UPDATE chat_local_otp SET expires_at=0 WHERE id=?').run(expired.challenge_id);assert.throws(()=>identity.verify('a',{challenge_id:expired.challenge_id,device:'device-third',code:'000000'}));
 }finally{f.close();}
});

test('encrypted local backup restores a standalone SQLite copy without outbound requests',async()=>{
 const {LocalOtpProvider,LocalBackupProvider,LocalStorageProvider}=await import('../dist/messaging/engine/providers/local-providers.js');const {mkdtemp,rm,writeFile}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const dir=await mkdtemp(join(tmpdir(),'alaber-local-test-'));const f=fixture();process.env.CHAT_LOCAL_BACKUP_DIR=join(dir,'backups');process.env.CHAT_LOCAL_STORAGE_DIR=join(dir,'files');try{
 const storage=new LocalStorageProvider();await storage.put('room/file',Buffer.from('local-only'));assert.equal((await storage.get('room/file')).toString(),'local-only');await assert.rejects(storage.put('room/file',Buffer.from('overwrite')));assert.throws(()=>storage.path('../escape'));
 f.engine.send(f.a,f.room,{body:'Permanent local message',nonce:'backup'});const backups=new LocalBackupProvider(new LocalOtpProvider());const result=await backups.create(f.db);const restored=await backups.verify(result.id);const file=join(dir,'restored.sqlite');await writeFile(file,restored);const copy=new DatabaseSync(file,{readOnly:true});assert.equal(copy.prepare('SELECT body FROM message_texts').get().body,'Permanent local message');assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');copy.close();
 }finally{f.close();await rm(dir,{recursive:true,force:true});delete process.env.CHAT_LOCAL_BACKUP_DIR;delete process.env.CHAT_LOCAL_STORAGE_DIR;}
});


async function smartFixture(){
 const {chatLocalMigration}=await import('../dist/migrations/072_chat_local.js');
 const {ChatSmartLocal}=await import('../dist/messaging/engine/chat-smart-local.js');
 const {ChatLocalFeatures}=await import('../dist/messaging/engine/chat-local-features.js');
 const f=fixture();
 f.db.exec("ALTER TABLE users ADD COLUMN email TEXT;ALTER TABLE users ADD COLUMN password_hash TEXT;ALTER TABLE user_company_roles ADD COLUMN role_id TEXT;CREATE TABLE roles(id TEXT PRIMARY KEY,code TEXT,name TEXT,is_system INTEGER);CREATE TABLE permissions(id TEXT PRIMARY KEY,code TEXT);CREATE TABLE role_permissions(role_id TEXT,permission_id TEXT);INSERT INTO permissions VALUES('read','catalog:read');");
 f.db.exec(chatLocalMigration);
 const features=new ChatLocalFeatures(f.records,f.engine),smart=new ChatSmartLocal(f.records,f.engine,features);
 return {...f,features,smart};
}

test('local FAQ has no invented stock, price, discount or payment confirmation',async()=>{
 const {localFaq}=await import('../dist/messaging/engine/chat-smart-local.js');
 for(const query of ['بكم السعر','متوفر','خصم','الدفع','التوصيل','الدوام','استرجاع']){
  const result=localFaq({},query);assert.equal(result.payment_confirmed,false);assert.equal(result.reserved,false);assert.equal(result.requires_explicit_checkout,true);
 }
 assert.match(localFaq({},'متوفر').answer,/غير مؤكد/);assert.match(localFaq({},'خصم').answer,/لا يوجد خصم مؤكد/);
 assert.match(localFaq({city:'مدينة اختبار',hours:'ساعات محددة'},'الدوام').answer,/ساعات محددة/);
});
test('store knowledge requires manager, validates shape, and is company isolated',async()=>{
 const f=await smartFixture();try{
  assert.throws(()=>f.smart.settings(f.a,{hours:'مفتوح'}));
  assert.throws(()=>f.smart.settings(f.owner,{paymentMethods:'bad'}));
  assert.throws(()=>f.smart.settings(f.owner,{unknown:'bad'}));
  f.smart.settings(f.owner,{hours:'موعد معتمد',paymentMethods:['وسيلة منشورة']});
  assert.match(f.smart.faq(f.a,'الدوام').answer,/موعد معتمد/);
  assert.deepEqual(f.smart.settings({user:'foreign',company:'b'}),{});
  assert.throws(()=>f.smart.settings({user:'foreign',company:'a'}));
 }finally{f.close();}
});
test('smart suggestions are drafts and summary never confirms a payment claim',async()=>{
 const f=await smartFixture();try{
  f.engine.send(f.a,f.room,{body:'دفعت، عندي مشكلة تأخير',nonce:'claim'});
  const count=f.db.prepare('SELECT count(*) n FROM message_texts').get().n;
  const suggestions=f.smart.replies(f.agent,f.room);assert.equal(suggestions.auto_send,false);assert.equal(suggestions.replies.length,3);
  const summary=f.smart.summarize(f.agent,f.room);assert.match(summary.summary,/ليس تأكيدًا ماليًا/);assert.equal(summary.requires_employee_send,true);
  assert.equal(f.db.prepare('SELECT count(*) n FROM message_texts').get().n,count);
 }finally{f.close();}
});
test('assistant request retries preserve exactly one question and one reply',async()=>{
 const f=await smartFixture();try{
  const room=f.features.assistantRoom(f.a).id;
  assert.equal(f.engine.list(f.a).find(r=>r.id===room).kind,'assistant');
  const first=f.smart.ask(f.a,room,'طرق الدفع','stable-key');
  const replay=f.smart.ask(f.a,room,'طرق الدفع','stable-key');
  assert.equal(first.answer,replay.answer);assert.equal(replay.replayed,true);
  assert.equal(f.engine.messages(f.a,room).length,2);
  assert.throws(()=>f.smart.ask(f.a,room,'نص مختلف','stable-key'));
  assert.throws(()=>f.smart.ask(f.agent,room,'اختراق','other-key'));
  assert.throws(()=>f.smart.ask(f.a,f.room,'سؤال','other-key'));
 }finally{f.close();}
});
test('assistant purchase flow remains a draft and a retry cannot advance it twice',async()=>{
 const f=await smartFixture();try{
  const room=f.features.assistantRoom(f.a).id;
  assert.equal(f.smart.ask(f.a,room,'اريد الطلب','flow-1').flow.step,'size');
  assert.equal(f.smart.ask(f.a,room,'مقاس مختار','flow-2').flow.step,'address');
  f.smart.ask(f.a,room,'مقاس مختار','flow-2');
  const persisted=JSON.parse(f.db.prepare('SELECT state_json FROM chat_flow_sessions WHERE room_id=?').get(room).state_json);
  assert.equal(persisted.step,'address');assert.equal(persisted.values.size,'مقاس مختار');
  assert.equal(f.smart.ask(f.a,room,'عنوان مراجعة','flow-3').flow.financial_write,false);
  const texts=f.engine.messages(f.a,room);assert.equal(texts.length,6);
 }finally{f.close();}
});
test('assistant transaction rolls back question when reply fails',async()=>{
 const f=await smartFixture();try{
  const room=f.features.assistantRoom(f.a).id;
  f.features.appendAssistant=()=>{throw Error('simulated local storage failure');};
  assert.throws(()=>f.smart.ask(f.a,room,'الدفع','failed-key'));
  assert.equal(f.engine.messages(f.a,room).length,0);
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_flow_sessions WHERE room_id=?').get(room).n,0);
 }finally{f.close();}
});


test('two independent clients exchange and acknowledge over verified localhost TLS/WSS',async()=>{
 const {createServer}=await import('node:https');const {WebSocket}=await import('ws');
 const {ChatSocketService}=await import('../dist/messaging/engine/chat-socket.service.js');
 const {mkdtemp,readFile,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {execFileSync}=await import('node:child_process');
 const dir=await mkdtemp(join(tmpdir(),'alaber-wss-')),f=fixture(),peers=[];let server,sockets;
 const clients={customer:f.a,service:f.agent};
 try{
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-keyout',join(dir,'key.pem'),'-out',join(dir,'cert.pem'),'-subj','/CN=localhost','-addext','subjectAltName=IP:127.0.0.1,DNS:localhost'],{stdio:'ignore'});
  const ca=await readFile(join(dir,'cert.pem'));
  server=createServer({key:await readFile(join(dir,'key.pem')),cert:ca});await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const auth={verifyAccess(token){const a=clients[token];if(!a)throw Error('Invalid token');return {sub:a.user};}};
  sockets=new ChatSocketService({httpAdapter:{getHttpServer:()=>server}},auth,f.records);sockets.onApplicationBootstrap();
  assert.throws(()=>sockets.ticket(f.agent,'customer'),/subject mismatch/);
  function next(ws,type){return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{ws.off('message',read);reject(Error('Timeout '+type));},4000);const read=raw=>{const d=JSON.parse(raw.toString());if(d.type===type){clearTimeout(timer);ws.off('message',read);resolve(d);}};ws.on('message',read);});}
  async function open(actor,token){const ticket=sockets.ticket(actor,token).ticket,ws=new WebSocket(`wss://127.0.0.1:${server.address().port}/v1/chat/socket?ticket=${ticket}`,{ca,rejectUnauthorized:true});peers.push(ws);await next(ws,'ready');assert.equal(ws._socket.authorized,true);const sub=next(ws,'subscribed');ws.send(JSON.stringify({type:'subscribe',room:f.room}));await sub;return ws;}
  const a=await open(f.a,'customer'),b=await open(f.agent,'service');
  const delivery=next(b,'message'),sent=f.engine.send(f.a,f.room,{body:'Local TLS integration only',nonce:'tls-test'});assert.equal((await delivery).message_id,sent.id);
  const receipt=next(a,'receipt');f.engine.receipt(f.agent,f.room,[sent.id],true);await receipt;assert.equal(f.engine.messages(f.a,f.room)[0].status,'read');
  const typing=next(a,'typing');b.send(JSON.stringify({type:'typing',room:f.room,active:true}));assert.equal((await typing).user,'agent');
  const ended=new Promise(r=>b.once('close',r));f.db.prepare('DELETE FROM user_company_access WHERE user_id=?').run('agent');f.records.notify(f.a,f.room,'message');await ended;
 }finally{for(const ws of peers)ws.terminate();sockets?.onModuleDestroy();if(server)await new Promise(r=>server.close(r));f.close();await rm(dir,{recursive:true,force:true});}
});

test('encrypted backup verifies and stages SQLite plus private media, rejects tamper and overwrite',async()=>{
 const {LocalOtpProvider,LocalBackupProvider,LocalStorageProvider}=await import('../dist/messaging/engine/providers/local-providers.js');const {mkdtemp,readFile,writeFile,rm,access,readdir}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const {createHash}=await import('node:crypto');
 const dir=await mkdtemp(join(tmpdir(),'alaber-media-restore-')),f=fixture();process.env.CHAT_LOCAL_BACKUP_DIR=join(dir,'backups');process.env.CHAT_LOCAL_STORAGE_DIR=join(dir,'media');
 try{
  const files=new LocalStorageProvider(),bytes=Buffer.from('%PDF-1.7 local fixture only'),sha=createHash('sha256').update(bytes).digest('hex');await files.put('chat/a/room/file',bytes);
  f.db.prepare("INSERT INTO chat_uploads(id,company_id,room_id,uploader_id,object_key,mime,size,sha256,state,created_at) VALUES('media-restore','a',?,'alice',?,'application/pdf',?,?,'verified',?)").run(f.room,'chat/a/room/file',bytes.length,sha,Date.now());
  const backups=new LocalBackupProvider(new LocalOtpProvider()),saved=await backups.create(f.db),target=join(dir,'restored');
  const dbBytes=await backups.bundle.verifyBundle(saved.id,target);assert.equal(dbBytes.subarray(0,16).toString(),'SQLite format 3\0');assert.deepEqual(await readFile(join(target,'chat-media/chat/a/room/file')),bytes);
  assert.equal(new DatabaseSync(join(target,'database.sqlite'),{readOnly:true}).prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  await assert.rejects(backups.bundle.verifyBundle(saved.id,target));
  const encrypted=join(dir,'backups',saved.id+'.enc'),bad=await readFile(encrypted);bad[bad.length-20]^=1;await writeFile(encrypted,bad);await assert.rejects(backups.bundle.verifyBundle(saved.id,join(dir,'bad-restore')));await assert.rejects(access(join(dir,'bad-restore')));
  assert.equal((await readdir(join(dir,'backups'))).some(n=>n.startsWith('.snapshot-')||n.startsWith('.verify-')||n.endsWith('.partial')),false);
 }finally{f.close();await rm(dir,{recursive:true,force:true});delete process.env.CHAT_LOCAL_BACKUP_DIR;delete process.env.CHAT_LOCAL_STORAGE_DIR;}
});

test('missing private media fails backup without publishing partial plaintext',async()=>{
 const {LocalOtpProvider,LocalBackupProvider}=await import('../dist/messaging/engine/providers/local-providers.js');const {mkdtemp,readdir,rm}=await import('node:fs/promises');const {tmpdir}=await import('node:os');const {join}=await import('node:path');const dir=await mkdtemp(join(tmpdir(),'alaber-backup-fail-')),f=fixture();process.env.CHAT_LOCAL_BACKUP_DIR=join(dir,'backups');process.env.CHAT_LOCAL_STORAGE_DIR=join(dir,'files');try{
  f.db.prepare("INSERT INTO chat_uploads(id,company_id,room_id,uploader_id,object_key,mime,size,sha256,state,created_at) VALUES('missing','a',?,'alice','chat/missing','application/pdf',1,?,'verified',?)").run(f.room,'0'.repeat(64),Date.now());await assert.rejects(new LocalBackupProvider(new LocalOtpProvider()).create(f.db));assert.deepEqual(await readdir(join(dir,'backups')),[]);
 }finally{f.close();await rm(dir,{recursive:true,force:true});delete process.env.CHAT_LOCAL_BACKUP_DIR;delete process.env.CHAT_LOCAL_STORAGE_DIR;}
});

test('group roles require active membership and removal preserves immutable history',async()=>{
 const f=await smartFixture();try{
  const id=f.legacy.create('owner','a',{title:'Group test',kind:'group',invitees:['alice']}).id;
  assert.throws(()=>f.features.group(f.owner,id,{user:'alice',action:'moderator'}));f.legacy.accept('alice','a',id);
  f.engine.send(f.a,id,{body:'Keep group history',nonce:'group'});f.features.group(f.owner,id,{user:'alice',action:'moderator'});
  assert.equal(f.features.members(f.owner,id).find(m=>m.id==='alice').role,'moderator');f.features.group(f.owner,id,{user:'alice',action:'remove'});
  assert.throws(()=>f.engine.messages(f.a,id));assert.equal(f.engine.messages(f.owner,id).length,1);assert.equal(f.db.prepare('SELECT count(*) n FROM chat_group_roles WHERE room_id=?').get(id).n,0);
 }finally{f.close();}
});

test('Arabic archive PDF is generated with embedded font independent of current directory',async()=>{
 const f=await smartFixture();try{
  f.engine.send(f.a,f.room,{body:'مرحبا هذه مراجعة عربية لسجل الدردشة',nonce:'arabic-pdf'});
  const bytes=await f.features.pdf(f.a,f.room);assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.ok(bytes.length>5000);assert.ok(bytes.includes(Buffer.from('/FontFile2')));
 }finally{f.close();}
});
