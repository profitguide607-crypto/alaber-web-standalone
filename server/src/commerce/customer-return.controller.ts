import {Body,Controller,Get,Headers,Param,Post,Req,UseGuards} from '@nestjs/common';
import {IsIn,IsInt,IsOptional,IsString,MaxLength,Min,MinLength} from 'class-validator';
import {AccessTokenGuard} from '../auth/access-token.guard';
import {CustomerReturnService} from './customer-return.service';
class ReturnDto{@IsString() @MinLength(3) @MaxLength(500) reason!:string;}
class ReviewDto{
 @IsIn(['reviewing','rejected','fulfilled']) state!:string;
 @IsString() @MinLength(3) @MaxLength(500) note!:string;
 @IsInt() @Min(0) expectedRevision!:number;
 @IsOptional() @IsString() @MaxLength(128) salesReturnId?:string;
 @IsOptional() @IsString() @MaxLength(128) idempotencyKey?:string;
 @IsOptional() @IsString() @MaxLength(128) idempotency_key?:string;
}
@Controller()
export class CustomerReturnController {
 constructor(private readonly service:CustomerReturnService){}
 @UseGuards(AccessTokenGuard) @Post('orders/:orderId/return-requests') submit(@Req() r:{userId:string},@Param('orderId') id:string,@Body() b:ReturnDto){return this.service.submitUser(r.userId,id,b.reason);}
 @UseGuards(AccessTokenGuard) @Get('orders/:orderId/return-requests') list(@Req() r:{userId:string},@Param('orderId') id:string){return this.service.listUser(r.userId,id);}
 @Post('guest/orders/:orderId/return-requests') guest(@Headers('x-guest-session') token:string,@Param('orderId') id:string,@Body() b:ReturnDto){return this.service.submitGuest(token,id,b.reason);}
 @Get('guest/orders/:orderId/return-requests') guestList(@Headers('x-guest-session') token:string,@Param('orderId') id:string){return this.service.listGuest(token,id);}
 @UseGuards(AccessTokenGuard) @Post('companies/:companyId/return-requests/:id/review') review(@Req() r:{userId:string},@Param('companyId') c:string,@Param('id') id:string,@Body() b:ReviewDto){return this.service.review(r.userId,c,id,{...b,idempotencyKey:b.idempotencyKey??b.idempotency_key});}
}
