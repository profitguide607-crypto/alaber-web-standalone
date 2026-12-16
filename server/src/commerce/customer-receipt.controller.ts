import { Body, Controller, Headers, Param, Post, Req, UseGuards } from '@nestjs/common';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CustomerReceiptService } from './customer-receipt.service';
export class CustomerReceiptDto {
  @IsIn(['paid','credit']) mode!: 'paid'|'credit';
  @IsOptional() @IsString() @MaxLength(500) undertaking?:string;
}
@Controller()
export class CustomerReceiptController {
  constructor(private readonly service:CustomerReceiptService) {}
  @UseGuards(AccessTokenGuard)
  @Post('orders/:orderId/receipt') confirm(@Req() req:{userId:string},@Param('orderId') id:string,@Body() body:CustomerReceiptDto) {
    return this.service.confirmUser(req.userId,id,body);
  }
  @Post('guest/orders/:orderId/receipt') guest(@Headers('x-guest-session') token:string,@Param('orderId') id:string,@Body() body:CustomerReceiptDto) {
    return this.service.confirmGuest(token,id,body);
  }
}
