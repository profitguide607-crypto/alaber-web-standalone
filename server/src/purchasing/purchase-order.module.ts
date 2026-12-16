import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccountingModule } from '../accounting/accounting.module';
import { PurchaseOrderController } from './purchase-order.controller';
import { PurchaseOrderService } from './purchase-order.service';
import { PurchaseInvoicePrintService } from './purchase-invoice-print.service';

@Module({ imports: [AuthModule, AccountingModule], controllers: [PurchaseOrderController], providers: [PurchaseOrderService, PurchaseInvoicePrintService], exports: [PurchaseOrderService] })
export class PurchaseOrderModule {}
