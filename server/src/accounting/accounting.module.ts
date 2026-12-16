import { CompanyMediaController } from './company-media.controller';
import { PaymentDestinationProfileController } from './payment-destination-profile.controller';
import { CompanyPolicyController, CompanyPolicyService } from './company-policy.controller';
import { SalesTaxReportService } from './sales-tax-report.service';
import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database.module';
import { AuthModule } from '../auth/auth.module';
import { AccountingController } from './accounting.controller';
import { AccountingService } from './accounting.service';
import { InventoryService } from './inventory.service';
import { SalesService } from './sales.service';
import { PrintService } from './print.service';
import { CurrencyService } from './currency.service';
import { CurrencyCatalogController, CurrencyController } from './currency.controller';
import { CostCenterService } from './cost-centers.service';
import { FinancialReportingService } from './financial-reporting.service';
import { CustomerDirectoryService } from './customer-directory.service';
import { BankAccountsService } from './bank-accounts.service';
import { WalletAccountsService } from './wallet-accounts.service';
import { AccountCurrenciesService } from './account-currencies.service';
import { ConsolidatedReportsController, CostCenterController } from './reporting.controller';
import { TaxPolicyController } from './tax-policy.controller';
import { TaxPolicyService } from './tax-policy.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { CompanyUsersAdminService } from './company-users-admin.service';

@Module({
  imports:[DatabaseModule,AuthModule,NotificationsModule],
  controllers:[CompanyMediaController,PaymentDestinationProfileController,CompanyPolicyController,AccountingController,CurrencyController,CurrencyCatalogController,CostCenterController,ConsolidatedReportsController,TaxPolicyController],
  providers:[SalesTaxReportService,CompanyPolicyService,AccountingService,InventoryService,SalesService,PrintService,CurrencyService,CostCenterService,FinancialReportingService,CustomerDirectoryService,BankAccountsService,WalletAccountsService,AccountCurrenciesService,TaxPolicyService,CompanyUsersAdminService],
  exports:[AccountingService,InventoryService,SalesService,PrintService,CurrencyService,CostCenterService,FinancialReportingService,CustomerDirectoryService,BankAccountsService,WalletAccountsService,AccountCurrenciesService,TaxPolicyService],
})
export class AccountingModule {}
