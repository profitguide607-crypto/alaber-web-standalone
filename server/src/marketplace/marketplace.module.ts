import { Module } from '@nestjs/common';
import { AccountingModule } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';
import { MarketplaceController } from './marketplace.controller';
import { MarketplaceOfferService } from './marketplace-offer.service';
import { MarketplaceCommissionService } from './marketplace-commission.service';
import { MarketplaceService } from './marketplace.service';

@Module({
  imports: [AccountingModule, AuthModule],
  controllers: [MarketplaceController],
  providers: [MarketplaceService, MarketplaceOfferService, MarketplaceCommissionService],
  exports: [MarketplaceOfferService, MarketplaceCommissionService],
})
export class MarketplaceModule {}
