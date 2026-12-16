import { Injectable,OnApplicationBootstrap,OnModuleDestroy } from '@nestjs/common';
import { ChatRecords } from './chat-records';
import { LocalBackupProvider } from './providers/local-providers';
import { logError } from '../../common/privacy-logger';
@Injectable()
export class ChatBackupService implements OnApplicationBootstrap,OnModuleDestroy {
 private timer?:ReturnType<typeof setInterval>;private busy=false;
 constructor(private readonly r:ChatRecords,private readonly provider:LocalBackupProvider){}
 onApplicationBootstrap(){if(process.env.CHAT_DAILY_BACKUP_ENABLED!=='true')return;this.timer=setInterval(()=>{void this.run().catch(()=>logError('ALABER_LOCAL_BACKUP_FAILED'));},60000);this.timer.unref();}
 async run(){if(this.busy)return;this.busy=true;try{const last=this.r.db.prepare('SELECT completed_at FROM chat_backup_runs ORDER BY completed_at DESC LIMIT 1').get() as {completed_at:number}|undefined;if(last&&Date.now()-last.completed_at<86400000)return;const result=await this.provider.create(this.r.db);this.r.db.prepare('INSERT INTO chat_backup_runs(id,object_key,sha256,completed_at) VALUES(?,?,?,?)').run(result.id,result.id,result.sha256,Date.now());return result;}finally{this.busy=false;}}
 onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
}
