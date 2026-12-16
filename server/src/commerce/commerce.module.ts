import { CustomerReturnController } from './customer-return.controller';
import { CustomerReturnService } from './customer-return.service';
import { CommandDecisionController } from './command-decision.controller';
import { AftercareController } from './aftercare.controller';
import { FailedDeliveryService } from '../accounting/failed-delivery.service';
import { CustomerRefundsService } from '../accounting/customer-refunds.service';
import { DeliveryCategoriesService } from '../shipping/delivery-categories.service';
import { DeliveryCategoriesController } from '../shipping/delivery-categories.controller';
import { CustomerReceiptController } from './customer-receipt.controller';
import { CustomerReceiptService } from './customer-receipt.service';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';
import { GuestController } from './guest.controller';
import { AccountingModule } from '../accounting/accounting.module';
import { MarketplaceModule } from '../marketplace/marketplace.module';

@Module({ imports: [AuthModule,AccountingModule,MarketplaceModule], controllers: [CustomerReturnController,CommandDecisionController,AftercareController,DeliveryCategoriesController,CommerceController,GuestController,CustomerReceiptController], providers: [CustomerReturnService,FailedDeliveryService,CustomerRefundsService,DeliveryCategoriesService,CommerceService,CustomerReceiptService], exports: [CommerceService,CustomerReceiptService] })
export class CommerceModule {}
