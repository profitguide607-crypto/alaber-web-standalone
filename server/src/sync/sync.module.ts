import { Module } from '@nestjs/common';
import { DeviceModule } from '../devices/device.module';
import { DatabaseModule } from '../database.module';
import { AuthModule } from '../auth/auth.module';
import { AccountingModule } from '../accounting/accounting.module';
import { CommerceModule } from '../commerce/commerce.module';
import { PurchaseOrderModule } from '../purchasing/purchase-order.module';
import { CatalogModule } from '../catalog/catalog.module';
import { AlaberConnectModule } from '../connect/alaber-connect.module';
import { SyncController } from './sync.controller';
import { SyncWaitController } from './sync-wait.controller';
import { SyncService } from './sync.service';
import { SyncDomainApplier } from './sync-domain-applier';
import { CommerceSyncApplier } from './commerce-sync-applier';

@Module({
  imports: [DeviceModule, DatabaseModule, AuthModule, AccountingModule, CommerceModule, PurchaseOrderModule, CatalogModule, AlaberConnectModule],
  controllers: [SyncController, SyncWaitController],
  providers: [SyncService, SyncDomainApplier, CommerceSyncApplier],
})
export class SyncModule {}
