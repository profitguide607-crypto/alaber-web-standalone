import { Body, Controller, Get, Headers, HttpCode, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AlaberConnectService } from './alaber-connect.service';
import { AssistantChatDto, SaveKnowledgeDto, SaveStoreDto, SaveWhatsappDto, TestWhatsappDto } from './alaber-connect.dto';

@Controller()
export class AlaberConnectController {
  constructor(private readonly connect: AlaberConnectService) {}
  @Get('connect/status/:merchantId') @UseGuards(AccessTokenGuard)
  status(@Req() req:any, @Query() _query:any) { return this.connect.status(req.userId, req.params.merchantId); }
  @Post('connect/whatsapp/save') @UseGuards(AccessTokenGuard) @HttpCode(200)
  saveWhatsapp(@Req() req:any,@Body() body:SaveWhatsappDto) { return this.connect.saveWhatsapp(req.userId,body); }
  @Post('connect/store/save') @UseGuards(AccessTokenGuard) @HttpCode(200)
  saveStore(@Req() req:any,@Body() body:SaveStoreDto) { return this.connect.saveStore(req.userId,body); }
  @Post('connect/knowledge/save') @UseGuards(AccessTokenGuard) @HttpCode(200)
  saveKnowledge(@Req() req:any,@Body() body:SaveKnowledgeDto) { return this.connect.saveKnowledge(req.userId,body); }
  @Post('connect/whatsapp/test') @UseGuards(AccessTokenGuard) @HttpCode(200)
  testWhatsapp(@Req() req:any,@Body() body:TestWhatsappDto) { return this.connect.testMessage(req.userId,body); }
  @Get('webhook/whatsapp')
  verify(@Query('hub.mode') mode?:string,@Query('hub.verify_token') token?:string,@Query('hub.challenge') challenge?:string) { return this.connect.verifyWebhook(mode,token,challenge); }
  @Post('webhook/whatsapp') @HttpCode(200)
  receive(@Req() req:any,@Headers('x-hub-signature-256') signature:string|undefined,@Body() body:any) {
    const raw=Buffer.isBuffer(req.rawBody)?req.rawBody:Buffer.from(JSON.stringify(body??{})); return this.connect.receiveWebhook(signature,raw,body);
  }
  @Post('assistant/chat') @UseGuards(AccessTokenGuard) @HttpCode(200)
  chat(@Req() req:any,@Body() body:AssistantChatDto) { return this.connect.chat(req.userId,body); }
}
