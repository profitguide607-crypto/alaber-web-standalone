import { LocalBackupBundle } from './local-backup-bundle';
import { Injectable, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createCipheriv,createDecipheriv,randomBytes,randomInt,createHash,timingSafeEqual } from 'node:crypto';
import { mkdir,open,readFile,rename,stat } from 'node:fs/promises';
import { resolve,join } from 'node:path';
import { backup,DatabaseSync } from 'node:sqlite';
export interface IOtpProvider {issue():string;seal(value:string):string;unseal(value:string):string;verify(cipher:string,code:string):boolean;}
export interface IStorageProvider {put(key:string,bytes:Buffer):Promise<void>;get(key:string):Promise<Buffer>;exists(key:string):Promise<boolean>;}
export interface INotificationProvider {publish(receiver:string,room:string,event:Record<string,unknown>):void;}
export interface IBackupProvider {create(database:DatabaseSync):Promise<{id:string;sha256:string}>;verify(id:string):Promise<Buffer>;}
@Injectable()
export class LocalOtpProvider implements IOtpProvider {
 private key(){const text=process.env.CHAT_LOCAL_SECRET??process.env.CHAT_AUDIT_HMAC_KEY;if(!text||text.length<32)throw new ServiceUnavailableException('Local chat secret required');return createHash('sha256').update(text).digest();}
 issue(){return randomInt(0,1000000).toString().padStart(6,'0');}
 seal(value:string){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',this.key(),iv);const data=Buffer.concat([c.update(value,'utf8'),c.final()]);return Buffer.concat([iv,c.getAuthTag(),data]).toString('base64url');}
 unseal(value:string){const b=Buffer.from(value,'base64url');const d=createDecipheriv('aes-256-gcm',this.key(),b.subarray(0,12));d.setAuthTag(b.subarray(12,28));return Buffer.concat([d.update(b.subarray(28)),d.final()]).toString('utf8');}
 verify(cipher:string,code:string){if(!/^[0-9]{6}$/.test(code))return false;const a=Buffer.from(this.unseal(cipher)),b=Buffer.from(code);return a.length===b.length&&timingSafeEqual(a,b);}
}
@Injectable()
export class LocalStorageProvider implements IStorageProvider {
 root(){return resolve(process.env.CHAT_LOCAL_STORAGE_DIR??'./data/chat-media');}
 path(key:string){if(!/^[a-zA-Z0-9/_-]{1,240}$/.test(key)||key.split('/').some(x=>x==='..'||x==='.'||!x))throw new BadRequestException('Invalid object key');const path=resolve(this.root(),key);if(!path.startsWith(this.root()+'/'))throw new BadRequestException();return path;}
 async put(key:string,bytes:Buffer){const path=this.path(key);await mkdir(resolve(path,'..'),{recursive:true,mode:0o700});const file=await open(path,'wx',0o600);try{await file.writeFile(bytes);}finally{await file.close();}}
 async get(key:string){return readFile(this.path(key));}
 async exists(key:string){try{await stat(this.path(key));return true;}catch{return false;}}
}
@Injectable()
export class LocalNotificationProvider implements INotificationProvider {
 readonly listeners=new Set<(event:Record<string,unknown>)=>void>();
 publish(receiver:string,room:string,event:Record<string,unknown>){for(const l of this.listeners)l({...event,receiver,room,channel:'ALABER_CHAT_CHANNEL'});}
}
@Injectable()
export class LocalBackupProvider implements IBackupProvider {
 constructor(private readonly crypt:LocalOtpProvider){}
 root(){return resolve(process.env.CHAT_LOCAL_BACKUP_DIR??'./data/chat-backups');}
 readonly bundle=new LocalBackupBundle();
 async create(database:DatabaseSync){return this.bundle.create(database);}
 async verify(id:string){if(!/^[0-9]+-[a-f0-9]{10}$/.test(id))throw new BadRequestException();const file=join(this.root(),id+'.enc');const header=await import('node:fs/promises').then(async fs=>{const h=await fs.open(file,'r');try{const b=Buffer.alloc(17);await h.read(b,0,17,0);return b;}finally{await h.close();}});if(header.toString()==='ALABER-BACKUP-V2\0')return this.bundle.verifyBundle(id);const text=await readFile(file,'utf8');const bytes=Buffer.from(this.crypt.unseal(text),'base64');if(bytes.subarray(0,16).toString()!=='SQLite format 3\u0000')throw new BadRequestException('Invalid backup');return bytes;}
}
