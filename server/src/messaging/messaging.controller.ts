import { ChatLocalFeatures } from './engine/chat-local-features';
import { ChatAccessGuard } from './engine/chat-local-identity';
import { Body,Controller,Get,Param,Post,Put,Query,Req,UseGuards } from '@nestjs/common';
import { IsArray,ArrayMinSize,ArrayMaxSize,IsString,MaxLength,IsIn,IsBoolean } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { ChatEngineService } from './engine/chat-engine.service';
import { MessagingService } from './messaging.service';
class CreateRoom {
 @IsString() @MaxLength(80) title!:string;
 @IsIn(['direct','group','support']) kind!:string;
 @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @IsString({each:true}) @MaxLength(128,{each:true}) invitees!:string[];
}
class SendText { @IsString() @MaxLength(4000) body!:string; @IsString() @MaxLength(80) nonce!:string; }
class SetLabel { @IsString() @MaxLength(32) label!:string; }
class SetAgent { @IsString() @MaxLength(80) name!:string; @IsString() @MaxLength(17) phone!:string; @IsBoolean() active!:boolean; }
@Controller('companies/:company/messages')
@UseGuards(ChatAccessGuard)
export class MessagingController {
 constructor(private readonly service:MessagingService,private readonly engine:ChatEngineService,private readonly local:ChatLocalFeatures){}
 @Get() list(@Req() r:{userId:string},@Param('company') c:string){return this.service.list(r.userId,c);}
 @Get('agents') agents(@Req() r:{userId:string},@Param('company') c:string){return this.service.agents(r.userId,c);}
 @Get('candidates') candidates(@Req() r:{userId:string},@Param('company') c:string){return this.service.candidates(r.userId,c);}
 @Post() create(@Req() r:{userId:string},@Param('company') c:string,@Body() b:CreateRoom){const result=this.service.create(r.userId,c,b);this.local.afterCreate({user:r.userId,company:c},result.id);return result;}
 @Get(':room/texts') texts(@Req() r:{userId:string},@Param('company') c:string,@Param('room') id:string,@Query('after') after?:string){return this.service.messages(r.userId,c,id,after===undefined?0:Number(after));}
 @Post(':room/texts') send(@Req() r:{userId:string},@Param('company') c:string,@Param('room') id:string,@Body() b:SendText){return this.engine.send({user:r.userId,company:c},id,b);}
 @Post(':room/accept') accept(@Req() r:{userId:string},@Param('company') c:string,@Param('room') id:string){return this.service.accept(r.userId,c,id);}
 @Post(':room/leave') leave(@Req() r:{userId:string},@Param('company') c:string,@Param('room') id:string){return this.service.leave(r.userId,c,id);}
 @Put(':room/label') label(@Req() r:{userId:string},@Param('company') c:string,@Param('room') id:string,@Body() b:SetLabel){return this.service.label(r.userId,c,id,b.label);}
 @Put('agents/:target') enroll(@Req() r:{userId:string},@Param('company') c:string,@Param('target') id:string,@Body() b:SetAgent){return this.service.enroll(r.userId,c,id,b);}
}
