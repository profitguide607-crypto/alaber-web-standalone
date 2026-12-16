import { BadRequestException,CanActivate,Controller,Body,Post,Get,Param,Req,Injectable,UnauthorizedException,ExecutionContext,UseGuards } from '@nestjs/common';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { AuthService } from '../../auth/auth.service';
import { AccessTokenGuard } from '../../auth/access-token.guard';
import { ChatRecords } from './chat-records';
import { LocalOtpProvider } from './providers/local-providers';
import { logInfo } from '../../common/privacy-logger';
@Injectable()
export class ChatLocalIdentity {
 constructor(private readonly r:ChatRecords,private readonly otp:LocalOtpProvider,private readonly auth:AuthService){}
 hash(v:string){return createHash('sha256').update(v).digest('hex');}
 challenge(company:string,input:Record<string,unknown>){
  if(process.env.NATIVE_MESSAGING_ENABLED!=='true')throw new BadRequestException('Chat disabled');
  const phone=this.r.text(input.phone,16),name=this.r.text(input.name,100),device=this.r.text(input.device,100);
  if(!/^\+[1-9][0-9]{7,14}$/.test(phone)||!this.r.db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=1').get(company))throw new BadRequestException();
  const phoneHash=this.hash(company+':'+phone),recent=this.r.db.prepare('SELECT count(*) n FROM chat_local_otp WHERE phone_hash=? AND expires_at>?').get(phoneHash,Date.now()-3600000) as {n:number};
  if(recent.n>=5)throw new BadRequestException('Try later');
  const code=this.otp.issue(),id=randomUUID();this.r.db.prepare('INSERT INTO chat_local_otp(id,company_id,phone_hash,phone_cipher,name,device_hash,code_cipher,expires_at) VALUES(?,?,?,?,?,?,?,?)').run(id,company,phoneHash,this.otp.seal(phone),name,this.hash(device),this.otp.seal(code),Date.now()+300000);
  // Never echo a code to an unauthenticated HTTP caller. The local operator distributes it.
  if(process.env.NODE_ENV==='development'&&process.env.CHAT_DEV_OTP_CONSOLE==='true')logInfo('ALABER_LOCAL_OTP',{challenge:id,redacted_code:'[redacted]',expires_in:300,ownership_proven:false,use_dev_endpoint:true});
  return {challenge_id:id,expires_in:300,delivery:'local_operator_only',phone_ownership_proven:false};
 }
 verify(company:string,input:Record<string,unknown>){
  const id=this.r.text(input.challenge_id,80),device=this.r.text(input.device,100),code=this.r.text(input.code,6);
  const row=this.r.db.prepare('SELECT * FROM chat_local_otp WHERE id=? AND company_id=?').get(id,company) as {expires_at:number;attempts:number;consumed:number;device_hash:string;code_cipher:string;phone_cipher:string;name:string}|undefined;
  if(!row||row.consumed||row.expires_at<Date.now()||row.attempts>=5||row.device_hash!==this.hash(device))throw new UnauthorizedException('Invalid challenge');
  this.r.db.prepare('UPDATE chat_local_otp SET attempts=attempts+1 WHERE id=?').run(id);if(!this.otp.verify(row.code_cipher,code))throw new UnauthorizedException('Invalid code');
  return this.r.atomic(()=>{
   const phone=this.otp.unseal(row.phone_cipher),old=this.r.db.prepare('SELECT * FROM chat_customers_identity WHERE merchant_id=? AND phone_number=?').get(company,phone) as {guest_customer_id:string;user_id:string;is_upgraded_to_customer:number}|undefined;
   if(old?.is_upgraded_to_customer)throw new UnauthorizedException('Use permanent account login');
   let user=old?.user_id;
   if(!user){user='guest-user-chat-'+randomUUID();this.r.db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,?,'active')").run(user,user+'@chat.local.invalid','!chat-only-no-password-login',row.name);this.r.db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run(user,company);this.r.db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run(user,company,'role-chat-guest');this.r.db.prepare('INSERT INTO chat_customers_identity(merchant_id,phone_number,full_name,guest_customer_id,user_id,verified_at) VALUES(?,?,?,?,?,?)').run(company,phone,row.name,user,user,new Date().toISOString());}
   this.r.db.prepare('UPDATE chat_local_otp SET consumed=1 WHERE id=?').run(id);this.r.db.prepare('UPDATE chat_local_sessions SET revoked=1 WHERE company_id=? AND user_id=?').run(company,user);
   const token='chatg_'+randomBytes(32).toString('base64url'),session=randomUUID(),expires=Date.now()+30*86400000;this.r.db.prepare('INSERT INTO chat_local_sessions(id,company_id,user_id,token_hash,device_hash,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').run(session,company,user,this.hash(token),this.hash(device),expires,Date.now());
   this.r.audit({user,company},'local.identity.session.issued',session,{challenge:id,phone_ownership_proven:false,previous_device_revoked:true});return {access_token:token,user_id:user,guest_customer_id:user,expires_at:expires,customer_type:'guest',local_verification_only:true};
  });
 }
 verifyToken(token:string){
  if(!token.startsWith('chatg_'))return this.auth.verifyAccess(token);
  const row=this.r.db.prepare('SELECT * FROM chat_local_sessions WHERE token_hash=? AND revoked=0 AND expires_at>?').get(this.hash(token),Date.now()) as {user_id:string;id:string;company_id:string}|undefined;if(!row)throw new UnauthorizedException();this.r.scope({user:row.user_id,company:row.company_id});return {sub:row.user_id,sid:row.id,company:row.company_id};
 }
 devCode(a:{user:string;company:string},id:string){this.r.manager(a);if(process.env.NODE_ENV!=='development'||process.env.CHAT_DEV_OTP_CONSOLE!=='true')throw new UnauthorizedException();const row=this.r.db.prepare('SELECT code_cipher FROM chat_local_otp WHERE id=? AND company_id=? AND consumed=0 AND expires_at>?').get(id,a.company,Date.now()) as {code_cipher:string}|undefined;if(!row)throw new BadRequestException();return {code:this.otp.unseal(row.code_cipher),development_only:true,phone_ownership_proven:false};}
 linkAfterPurchase(a:{user:string;company:string},token:string){
  this.r.scope(a);const guest=this.verifyToken(token);if(!('company' in guest)||guest.company!==a.company)throw new UnauthorizedException();
  const paid=this.r.db.prepare(`SELECT o.id FROM orders o JOIN sales_invoices i ON i.order_id=o.id AND i.company_id=o.company_id WHERE o.user_id=? AND o.company_id=? AND i.status='paid' AND i.total_minor>0 AND i.paid_minor>=i.total_minor ORDER BY o.created_at LIMIT 1`).get(a.user,a.company) as {id:string}|undefined;if(!paid)throw new BadRequestException('A confirmed successful purchase is required');
  return this.r.atomic(()=>{this.r.db.prepare('INSERT OR IGNORE INTO chat_identity_links(company_id,guest_user_id,permanent_user_id,order_id,created_at) VALUES(?,?,?,?,?)').run(a.company,guest.sub,a.user,paid.id,Date.now());const rooms=this.r.db.prepare('SELECT m.* FROM message_members m JOIN message_rooms r ON r.id=m.room_id WHERE r.company_id=? AND m.user_id=?').all(a.company,guest.sub) as {room_id:string;joined_seq:number;state:string}[];for(const m of rooms)this.r.db.prepare('INSERT INTO message_members(room_id,user_id,state,joined_seq) VALUES(?,?,?,?) ON CONFLICT(room_id,user_id) DO UPDATE SET joined_seq=MIN(joined_seq,excluded.joined_seq)').run(m.room_id,a.user,m.state,m.joined_seq);this.r.db.prepare('UPDATE chat_customers_identity SET is_registered=1,is_upgraded_to_customer=1 WHERE merchant_id=? AND user_id=?').run(a.company,guest.sub);this.r.db.prepare('UPDATE chat_local_sessions SET revoked=1 WHERE user_id=? AND company_id=?').run(guest.sub,a.company);this.r.audit(a,'guest.link.after.paid.purchase',guest.sub,{order:paid.id,authors_unchanged:true});return {linked:true,deleted_messages:0};});
 }
}
@Injectable()
export class ChatAccessGuard implements CanActivate {
 constructor(private readonly identity:ChatLocalIdentity){}
 canActivate(ctx:ExecutionContext){const req=ctx.switchToHttp().getRequest();const header=req.headers.authorization;if(typeof header!=='string'||!header.startsWith('Bearer '))throw new UnauthorizedException();const claims=this.identity.verifyToken(header.slice(7));if('company' in claims&&claims.company!==(req.params.company??req.params.companyId))throw new UnauthorizedException();req.userId=claims.sub;req.sessionFamilyId=claims.sid;return true;}
}
@Controller('companies/:company/chat-identity')
export class ChatIdentityController {
 constructor(private readonly identity:ChatLocalIdentity){}
 @Post('challenge') challenge(@Param('company') c:string,@Body() b:Record<string,unknown>){return this.identity.challenge(c,b);}
 @Post('verify') verify(@Param('company') c:string,@Body() b:Record<string,unknown>){return this.identity.verify(c,b);}
 @Get('dev/:id') @UseGuards(AccessTokenGuard) dev(@Req() r:{userId:string},@Param('company') c:string,@Param('id') id:string){return this.identity.devCode({user:r.userId,company:c},id);}
 @Post('link-after-purchase') @UseGuards(AccessTokenGuard) link(@Req() r:{userId:string},@Param('company') c:string,@Body() b:{guest_token:string}){return this.identity.linkAfterPurchase({user:r.userId,company:c},b.guest_token);}
}
