import { CartCommand } from './cart-mutation';
import { Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AddressCommand } from './address-mutation';
import { BadRequestException, Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AddressDto, CartItemDto, CheckoutDto, CheckoutQuoteDto, OrderStatusDto, ShipmentStatusDto } from './commerce.dto';
import { CommerceService } from './commerce.service';

type UserRequest = { userId: string };
type AddressHeaders = Record<string,string|undefined>;
function addressCommand(headers:AddressHeaders,action:AddressCommand['action'],id?:string):AddressCommand {
  return {protocol:headers['x-address-protocol']??'',action,id:id??headers['x-address-id']??'',
    actorId:headers['x-address-owner']??'',requestHash:headers['x-address-hash']??'',expectedRevision:headers['if-match']};
}

@Controller()
@UseGuards(AccessTokenGuard)
export class CommerceController {
  constructor(private readonly commerce: CommerceService) {}

  @Get('commerce/recovery/:kind/:operationId') receipt(@Req() req:UserRequest,@Param('kind') kind:string,@Param('operationId') id:string){return this.commerce.operationReceipt(req.userId,kind,id);}
  @Get('addresses') addresses(@Req() request: UserRequest) { return this.commerce.addresses(request.userId); }
  @Post('addresses') addAddress(@Req() request: UserRequest, @Body() body: AddressDto,@Headers() headers:AddressHeaders) {
    return this.commerce.addAddress(request.userId,{...body},headers['idempotency-key'],addressCommand(headers,'create'));
  }
  @Patch('addresses/:addressId') updateAddress(@Req() request: UserRequest,@Param('addressId') addressId:string,@Body() body:AddressDto,@Headers() headers:AddressHeaders) {
    return this.commerce.updateAddress(request.userId,addressId,{...body},headers['idempotency-key'],addressCommand(headers,'update',addressId));
  }
  @Delete('addresses/:addressId') deleteAddress(@Req() request: UserRequest,@Param('addressId') addressId:string,@Headers() headers:AddressHeaders) {
    return this.commerce.deleteAddress(request.userId,addressId,headers['idempotency-key'],addressCommand(headers,'delete',addressId));
  }
  @Get('cart') cart(@Req() request: UserRequest,@Res({passthrough:true}) response:FastifyReply) {const snapshot=this.commerce.cartSnapshot(request.userId);response.header('X-Cart-Revision',snapshot.revision);return snapshot.rows;}
  @Put('cart/items') setCartItem(@Req() request: UserRequest, @Body() body: CartItemDto,@Headers() headers:AddressHeaders) {
    return this.commerce.mutateCart(request.userId,headers['idempotency-key']??'',cartCommand(headers,'set',body.variantId,body.quantity,body.companyId,body.warehouseId));
  }
  @Delete('cart/items/:variantId') removeCartItem(@Req() request: UserRequest,@Param('variantId') variantId: string,@Headers() headers:AddressHeaders) {
    return this.commerce.mutateCart(request.userId,headers['idempotency-key']??'',cartCommand(headers,'delete',variantId,0,headers['x-cart-company']??'',headers['x-cart-warehouse']??''));
  }
  @Post('checkout/quote') quote(@Req() req:UserRequest,@Body() body:CheckoutQuoteDto){return this.commerce.checkoutQuote(req.userId,body.companyId,body.warehouseId,body.delivery,body.couponCode);}
  @Post('orders') checkout(@Req() request: UserRequest,@Body() body: CheckoutDto,@Headers('idempotency-key') key?: string,@Headers('x-commerce-owner') owner?:string) {
    if(body.cartRevision&&owner!==request.userId)throw new BadRequestException('Checkout actor differs');
    if (!key || key.length < 16 || key.length > 128) throw new BadRequestException('Idempotency-Key header (16–128 characters) is required');
    return this.commerce.checkout(request.userId,body.addressId,key,body.companyId,body.warehouseId,body.quoteCurrency,body.couponCode,body.reviewedPrice,body.reviewedItems,body.recognitionPolicy,body.cartRevision,body.delivery,body.reviewedQuoteHash);
  }
  @Get('orders') orders(@Req() request: UserRequest) { return this.commerce.orders(request.userId); }
  @Get('orders/:orderId') order(@Req() request: UserRequest,@Param('orderId') orderId: string) {
    return this.commerce.orderDetailForManager(request.userId,orderId);
  }
  @Patch('orders/:orderId/status') changeStatus(@Req() request: UserRequest,@Param('orderId') orderId: string,@Body() body: OrderStatusDto) {
    this.commerce.assertCanManageOrders(request.userId,orderId);
    return this.commerce.changeStatus(request.userId,orderId,body.status);
  }
  @Patch('orders/:orderId/shipment/status') changeShipmentStatus(@Req() request: UserRequest,@Param('orderId') orderId: string,@Body() body: ShipmentStatusDto) {
    return this.commerce.changeShipmentStatus(request.userId,orderId,body.status);
  }
}

function cartCommand(h:AddressHeaders,action:CartCommand['action'],variantId:string,quantity:number,companyId:string,warehouseId:string):CartCommand {
 return {protocol:h['x-cart-protocol']??'',actorId:h['x-cart-owner']??'',requestHash:h['x-cart-hash']??'',expectedRevision:h['if-match']??'',action,variantId,quantity,companyId,warehouseId};
}
