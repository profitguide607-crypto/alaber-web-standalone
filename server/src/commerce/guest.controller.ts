import { AccessTokenGuard } from '../auth/access-token.guard';
import { guestLinkOwnerCapabilities } from './guest-account-link';
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { CommerceService } from './commerce.service';
import { GuestAccountLinkDto, GuestAccountScopeDto, GuestAddressDto, GuestCartItemDto, GuestSessionDto } from './guest.dto';

@Controller('guest')
export class GuestController {
  constructor(private readonly commerce:CommerceService) {}

  @UseGuards(AccessTokenGuard)
  @Get('link/capabilities') capabilities(@Req() request:{userId:string}) {
    return guestLinkOwnerCapabilities(request.userId);
  }

  @UseGuards(AccessTokenGuard)
  @Get('link/preview') previewLink(@Req() request:{userId:string},@Headers('x-guest-session') token:string,@Query() scope:GuestAccountScopeDto) {
    return this.commerce.previewGuestLink(request.userId,token,scope);
  }
  @UseGuards(AccessTokenGuard)
  @Post('link') link(@Req() request:{userId:string},@Headers('x-guest-session') token:string,@Headers('idempotency-key') key:string,@Body() body:GuestAccountLinkDto) {
    return this.commerce.linkGuest(request.userId,token,key,body);
  }

  @Post('sessions') createSession(@Body() body:GuestSessionDto) {
    return this.commerce.createGuestSession(body.companyId,body.warehouseId);
  }
  @Get('sessions') session(@Headers('x-guest-session') token:string) {
    return this.commerce.guestSessionInfo(token);
  }
  @Get('cart') cart(@Headers('x-guest-session') token:string) {
    return this.commerce.guestCart(token);
  }
  @Put('cart/items') setCartItem(@Headers('x-guest-session') token:string,@Body() body:GuestCartItemDto) {
    return this.commerce.setGuestCartItem(token,body.variantId,body.quantity);
  }
  @Delete('cart/items/:variantId') @HttpCode(204) removeCartItem(@Headers('x-guest-session') token:string,@Param('variantId') variantId:string) {
    this.commerce.removeGuestCartItem(token,variantId);
  }
  @Post('orders') checkout(@Headers('x-guest-session') token:string,@Headers('idempotency-key') key:string,@Body() body:GuestAddressDto) {
    return this.commerce.checkoutGuest(token,key,body,body.quoteCurrency,body.couponCode,body.recognitionPolicy??'on_receipt_v1');
  }
  @Get('orders/:orderId') order(@Headers('x-guest-session') token:string,@Param('orderId') orderId:string) {
    return this.commerce.guestOrder(token,orderId);
  }
}
