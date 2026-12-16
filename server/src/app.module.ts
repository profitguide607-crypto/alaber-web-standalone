import { MessagingModule } from './messaging/messaging.module';
import { SearchModule } from './search/search.module';
import { Module } from '@nestjs/common';

import { DatabaseModule } from './database.module';
import { AuthModule } from './auth/auth.module';
import { CatalogModule } from './catalog/catalog.module';
import { CommerceModule } from './commerce/commerce.module';
import { AccountingModule } from './accounting/accounting.module';
import { HealthController } from './health.controller';
import { MarketplaceModule } from './marketplace/marketplace.module';
import { PurchaseOrderModule } from './purchasing/purchase-order.module';
import { ConnectorModule } from './connectors/connector.module';
import { AlaberConnectModule } from './connect/alaber-connect.module';
import { SyncModule } from './sync/sync.module';
import { DeviceModule } from './devices/device.module';
import { PaymentsModule } from './payments/payments.module';
import { NotificationsModule } from './notifications/notifications.module';

@Module({
  imports: [MessagingModule, SearchModule, DatabaseModule, AuthModule, CatalogModule, AccountingModule, CommerceModule, MarketplaceModule, PurchaseOrderModule, ConnectorModule, AlaberConnectModule, SyncModule, DeviceModule, PaymentsModule, NotificationsModule],
  controllers: [HealthController],
})
export class AppModule {}
