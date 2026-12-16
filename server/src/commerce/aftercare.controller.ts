import { Body, Controller, Get, Headers, Param, Post, Req, UseGuards } from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { FailedDeliveryService } from '../accounting/failed-delivery.service';
import { CustomerRefundsService } from '../accounting/customer-refunds.service';
export class CloseFailedDeliveryDto {
 @IsString() @MinLength(10) @MaxLength(1000) reason!:string;
 @IsBoolean() stockReturned!:boolean;
 @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedPaidMinor!:number;
}
export class RefundRequestDto {
 @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) amountMinor!:number;
 @IsString() @MinLength(1) @MaxLength(160) assetAccountId!:string;
 @IsString() @MinLength(10) @MaxLength(1000) reason!:string;
}
export class RefundEventDto {
 @IsIn(['uncertain','posted','not_sent']) kind!:'uncertain'|'posted'|'not_sent';
 @IsString() @MinLength(10) @MaxLength(1000) note!:string;
 @IsOptional() @IsString() @MaxLength(120) evidenceReference?:string;
 @IsOptional() @IsBoolean() confirmedExecuted?:boolean;
}
@Controller('companies/:companyId/orders/:orderId/aftercare')
@UseGuards(AccessTokenGuard)
export class AftercareController {
 constructor(private readonly failed:FailedDeliveryService,private readonly refunds:CustomerRefundsService){}
 @Get() summary(@Req() req:{userId:string},@Param('companyId') c:string,@Param('orderId') o:string){return this.refunds.summary(req.userId,c,o);}
 @Post('failed-delivery') close(@Req() req:{userId:string},@Param('companyId') c:string,@Param('orderId') o:string,@Headers('idempotency-key') key:string,@Body() body:CloseFailedDeliveryDto){return this.failed.close(req.userId,c,o,key,body);}
 @Post('refunds') request(@Req() req:{userId:string},@Param('companyId') c:string,@Param('orderId') o:string,@Headers('idempotency-key') key:string,@Body() body:RefundRequestDto){return this.refunds.request(req.userId,c,o,key,body);}
 @Post('refunds/:refundId/events') event(@Req() req:{userId:string},@Param('companyId') c:string,@Param('orderId') o:string,@Param('refundId') r:string,@Headers('idempotency-key') key:string,@Body() body:RefundEventDto){return this.refunds.event(req.userId,c,o,r,key,body);}
}
