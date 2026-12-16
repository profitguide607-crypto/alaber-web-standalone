import { Body, Controller, Get, Header, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CreatePurchaseOrderDto, PurchaseOrderQueryDto, ReceivePurchaseOrderDto, ReturnPurchaseOrderDto, SupplierPaymentDto, SupplierStatementQueryDto } from './purchase-order.dto';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseInvoicePrintService } from './purchase-invoice-print.service';

type UserRequest = { userId: string };
@Controller('purchasing/companies/:companyId/purchase-orders')
@UseGuards(AccessTokenGuard)
export class PurchaseOrderController {
  constructor(private readonly purchases: PurchaseOrderService, private readonly printing: PurchaseInvoicePrintService) {}
  @Get() list(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: PurchaseOrderQueryDto) { return this.purchases.list(req.userId, companyId, query); }
  @Get('suppliers/:supplierId/statement') statement(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('supplierId') supplierId: string, @Query() query: SupplierStatementQueryDto) { return this.purchases.supplierStatement(req.userId, companyId, supplierId, query); }
  @Post() create(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreatePurchaseOrderDto) { return this.purchases.create(req.userId, companyId, body); }
  @Post('manual-invoices') manualInvoice(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreatePurchaseOrderDto) { return this.purchases.createManualInvoice(req.userId, companyId, body); }
  @Get(':orderId') detail(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string) { return this.purchases.detailForUser(req.userId, companyId, orderId); }
  @Get(':orderId/print.pdf') @Header('Content-Type','application/pdf') async pdf(@Req() req: UserRequest,@Param('companyId') companyId:string,@Param('orderId') orderId:string) { this.purchases.detailForUser(req.userId,companyId,orderId); return this.printing.pdf(companyId,orderId); }
  @Get(':orderId/print.escpos') @Header('Content-Type','application/vnd.alaber.escpos; charset=utf-8') thermal(@Req() req: UserRequest,@Param('companyId') companyId:string,@Param('orderId') orderId:string) { this.purchases.detailForUser(req.userId,companyId,orderId); return this.printing.thermal(companyId,orderId); }
  @Post(':orderId/submit') submit(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string) { return this.purchases.submit(req.userId, companyId, orderId); }
  @Post(':orderId/approve') approve(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string) { return this.purchases.approve(req.userId, companyId, orderId); }
  @Post(':orderId/order') markOrdered(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string) { return this.purchases.markOrdered(req.userId, companyId, orderId); }
  @Post(':orderId/receive') receive(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string, @Body() body: ReceivePurchaseOrderDto) { return this.purchases.receive(req.userId, companyId, orderId, body); }
  @Post(':orderId/return') returnGoods(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string, @Body() body: ReturnPurchaseOrderDto) { return this.purchases.returnGoods(req.userId, companyId, orderId, body); }
  @Post(':orderId/pay') paySupplier(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string, @Body() body: SupplierPaymentDto) { return this.purchases.paySupplier(req.userId, companyId, orderId, body); }
}
