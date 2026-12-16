import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';
import { DatabaseModule } from '../database.module';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PaymentReceiptService } from './payment-receipt.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentIntentsController } from './payment-intents.controller';
import { PaymentIntentsService } from './payment-intents.service';

@Module({ imports: [DatabaseModule, AuthModule, AccountingModule, NotificationsModule], controllers: [PaymentsController, PaymentIntentsController], providers: [PaymentsService, PaymentReceiptService, PaymentIntentsService] })
export class PaymentsModule {}
