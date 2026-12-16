import { ChatLocalIdentity } from './chat-local-identity';
import { Optional, Injectable, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { AuthService } from '../../auth/auth.service';
import { ChatActor,ChatRecords } from './chat-records';
type Ticket={actor:ChatActor;token:string;expires:number};
@Injectable()
export class ChatSocketService implements OnApplicationBootstrap,OnModuleDestroy {
 private tickets=new Map<string,Ticket>();private clients=new Map<WebSocket,Ticket&{room:string;last:number;window:number;count:number}>();
 private server?:WebSocketServer;private heartbeat?:ReturnType<typeof setInterval>;
 private attach?:ReturnType<HttpAdapterHost['httpAdapter']['getHttpServer']>;
 constructor(private readonly host:HttpAdapterHost,private readonly auth:AuthService,private readonly records:ChatRecords,@Optional() private readonly local?:ChatLocalIdentity){}
 private verify(token:string){return this.local?this.local.verifyToken(token):this.auth.verifyAccess(token);}
 ticket(actor:ChatActor,token:string){this.records.scope(actor);if(this.verify(token).sub!==actor.user)throw Error('Chat ticket subject mismatch');const now=Date.now();for(const [k,t] of this.tickets)if(t.expires<now)this.tickets.delete(k);if(this.tickets.size>5000)throw Error('Chat ticket capacity');if([...this.tickets.values()].filter(t=>t.actor.user===actor.user).length>=8)throw Error('Chat ticket rate limit');const key=randomBytes(32).toString('base64url');this.tickets.set(key,{actor,token,expires:now+30000});return {ticket:key,expires_in:30,path:'/v1/chat/socket'};}
 onApplicationBootstrap(){
  this.server=new WebSocketServer({noServer:true,maxPayload:2048,perMessageDeflate:false});
  const server=this.host.httpAdapter.getHttpServer();this.attach=server;
  server.on('upgrade',this.upgrade);
  this.records.events.on('change',this.broadcast);
  this.heartbeat=setInterval(()=>{for(const [ws,c] of this.clients){try{this.verify(c.token);this.records.scope(c.actor);if(Date.now()-c.last>60000)throw Error('heartbeat');ws.ping();}catch{ws.close(1008,'Session ended');}}},20000);this.heartbeat.unref();
 }
 private upgrade=(req:import('node:http').IncomingMessage,socket:import('node:stream').Duplex,head:Buffer)=>{
  let path:URL;try{path=new URL(req.url??'', 'http://localhost');}catch{socket.destroy();return;}
  if(path.pathname!=='/v1/chat/socket'){socket.destroy();return;}
  const origin=req.headers.origin,allowed=(process.env.CHAT_ALLOWED_ORIGINS??process.env.CORS_ORIGINS??'').split(',').map(x=>x.trim()).filter(Boolean);
  const key=path.searchParams.get('ticket')??'',ticket=this.tickets.get(key);this.tickets.delete(key);
  if(!ticket||ticket.expires<Date.now()||(origin&&!allowed.includes(origin))||this.clients.size>=Number(process.env.CHAT_SOCKET_MAX_CLIENTS??1000)){socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');socket.destroy();return;}
  try{this.verify(ticket.token);this.records.scope(ticket.actor);}catch{socket.destroy();return;}
  this.server!.handleUpgrade(req,socket,head,ws=>{
   this.clients.set(ws,{...ticket,room:'',last:Date.now(),window:Date.now(),count:0});
   ws.on('pong',()=>{const c=this.clients.get(ws);if(c)c.last=Date.now();});
   ws.on('message',raw=>{try{
    const c=this.clients.get(ws)!;this.verify(c.token);this.records.scope(c.actor);c.last=Date.now();if(c.last-c.window>60000){c.window=c.last;c.count=0;}if(++c.count>120)throw Error('rate');
    const input=JSON.parse(raw.toString());if(input.type==='subscribe'){if(input.room!=='*')this.records.member(c.actor,String(input.room));c.room=String(input.room);ws.send(JSON.stringify({type:'subscribed',room:c.room}));}
    else if(input.type==='typing'){if(c.room!==input.room)throw Error('scope');this.records.member(c.actor,c.room);this.records.notify(c.actor,c.room,'typing',{user:c.actor.user,active:input.active===true,until:Date.now()+4000});}
    else if(input.type==='ping')ws.send('{"type":"pong"}');else throw Error('event');
   }catch{ws.close(1008,'Invalid event');}});
   ws.on('close',()=>{this.clients.delete(ws);});ws.on('error',()=>{ws.close();});ws.send('{"type":"ready"}');
  });
 };
 private broadcast=(event:Record<string,unknown>)=>{for(const [ws,c] of this.clients){if(c.actor.company!==event.company||ws.readyState!==WebSocket.OPEN)continue;try{this.verify(c.token);this.records.member(c.actor,String(event.room));if(event.type==='typing'&&c.room!==event.room)continue;if(ws.bufferedAmount>65536){ws.close(1013,'Reconnect required');continue;}ws.send(JSON.stringify(event));}catch{ws.close(1008,'Session changed');}}};
 onModuleDestroy(){if(this.heartbeat)clearInterval(this.heartbeat);this.records.events.off('change',this.broadcast);if(this.attach)this.attach.off('upgrade',this.upgrade);for(const ws of this.clients.keys())ws.close(1001,'Restart');this.server?.close();this.tickets.clear();}
}
