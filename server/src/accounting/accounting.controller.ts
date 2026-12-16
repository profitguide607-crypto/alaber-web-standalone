import { BadRequestException, Body, Controller, Delete, Get, Headers, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AccountingService } from './accounting.service';
import { SalesService } from './sales.service';
import { InventoryService } from './inventory.service';
import { PrintService } from './print.service';
import { CustomerDirectoryService } from './customer-directory.service';
import { BankAccountsService } from './bank-accounts.service';
import { WalletAccountsService } from './wallet-accounts.service';
import { AccountCurrenciesService } from './account-currencies.service';
import { CompanyUsersAdminService } from './company-users-admin.service';
import { AccountChartQueryDto, AccountStatusDto, BankAccountStatusDto, ClosePeriodDto, CompanyMembershipDto, CompanyProfileDto, CreateAccountDto, CreateBankAccountDto, CreateWalletAccountDto, CreateWarehouseDto, CreditApplicationDto, CreditDecisionDto, CurrencyDto, DateRangeDto, JournalDto, ManualSalesInvoiceDto, PaymentReceiptDto, ReversalDto, RoleAssignmentDto, SalesReturnDto, StockAdjustmentDto, StockReceiptDto, UpdateAccountDto } from './accounting.dto';

type UserRequest={userId:string};
@Controller('companies')
@UseGuards(AccessTokenGuard)
export class AccountingController {
  constructor(private readonly accounting:AccountingService,private readonly sales:SalesService,private readonly inventory:InventoryService,
    private readonly printing:PrintService,private readonly customers:CustomerDirectoryService,private readonly banks:BankAccountsService,private readonly wallets:WalletAccountsService,private readonly accountCurrencies:AccountCurrenciesService,
    private readonly usersAdmin:CompanyUsersAdminService){}
  @Get() companies(@Req() req:UserRequest){return this.accounting.companies(req.userId);}
  @Get(':companyId/profile') profile(@Req() req:UserRequest,@Param('companyId') companyId:string){ return this.accounting.companyProfile(req.userId,companyId); }
  @Patch(':companyId/profile') updateProfile(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CompanyProfileDto){ return this.accounting.updateCompanyProfile(req.userId,companyId,body); }
  @Patch(':companyId/currency') currency(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CurrencyDto){
    return this.accounting.configureCurrency(req.userId,companyId,body.currency);
  }
  @Post(':companyId/access/:targetUserId') grantAccess(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('targetUserId') targetUserId:string){
    return this.usersAdmin.grantMembershipByUserId(req.userId,companyId,targetUserId);
  }
  @Post(':companyId/access/:targetUserId/revoke') revokeAccess(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('targetUserId') targetUserId:string){
    return this.usersAdmin.revokeMembership(req.userId,companyId,targetUserId);
  }
  @Post(':companyId/memberships') addMembership(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CompanyMembershipDto){
    return this.usersAdmin.addMembershipByEmail(req.userId,companyId,body.email);
  }
  @Get(':companyId/users') companyUsers(@Req() req:UserRequest,@Param('companyId') companyId:string){
    return this.accounting.companyUsers(req.userId,companyId);
  }
  @Post(':companyId/users/:targetUserId/roles') assignRole(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('targetUserId') targetUserId:string,@Body() body:RoleAssignmentDto){
    return this.usersAdmin.assignRole(req.userId,companyId,targetUserId,body.roleCode);
  }
  @Delete(':companyId/users/:targetUserId/roles/:roleCode') removeRole(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('targetUserId') targetUserId:string,@Param('roleCode') roleCode:string){
    return this.usersAdmin.removeRole(req.userId,companyId,targetUserId,roleCode);
  }
  @Get(':companyId/accounts') accounts(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query() query:AccountChartQueryDto){
    return this.accounting.chart(req.userId,companyId,query);
  }
  @Get(':companyId/accounts/next-code') nextAccountCode(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query('parentAccountId') parentAccountId:string){
    return this.accounting.nextAccountCode(req.userId,companyId,parentAccountId);
  }
  @Post(':companyId/accounts') createAccount(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreateAccountDto){
    return this.accounting.createAccount(req.userId,companyId,body);
  }
  @Patch(':companyId/accounts/:accountId') updateAccount(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('accountId') accountId:string,@Body() body:UpdateAccountDto){
    return this.accounting.updateAccount(req.userId,companyId,accountId,body);
  }
  @Patch(':companyId/accounts/:accountId/status') setAccountStatus(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('accountId') accountId:string,@Body() body:AccountStatusDto){
    return this.accounting.setAccountStatus(req.userId,companyId,accountId,body.isActive);
  }
  @Post(':companyId/journals') journal(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:JournalDto){
    return this.accounting.createJournal(req.userId,companyId,body);
  }
  @Get(':companyId/journals') journals(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query() query:DateRangeDto){
    return this.accounting.journals(req.userId,companyId,query.from,query.to);
  }
  @Post(':companyId/journals/:entryId/reversal') reverse(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('entryId') entryId:string,@Body() body:ReversalDto){return this.accounting.reverseJournal(req.userId,companyId,entryId,body.reason);}
  @Get(':companyId/reports/trial-balance') trialBalance(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query() query:DateRangeDto){
    return this.accounting.trialBalance(req.userId,companyId,query.from,query.to);
  }
  @Get(':companyId/reports/profit-and-loss') profitAndLoss(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query() query:DateRangeDto){
    return this.accounting.profitAndLoss(req.userId,companyId,query.from,query.to);
  }
  @Get(':companyId/reports/balance-sheet') balanceSheet(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query('asOf') asOf:string){
    return this.accounting.balanceSheet(req.userId,companyId,asOf);
  }
  @Post(':companyId/periods/close') closePeriod(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:ClosePeriodDto){
    return this.accounting.closePeriod(req.userId,companyId,body.startsOn,body.endsOn);
  }
  @Get(':companyId/reports/inventory-valuation') inventoryValuation(@Req() req:UserRequest,@Param('companyId') companyId:string){
    return this.inventory.valuation(req.userId,companyId);
  }
  @Get(':companyId/inventory/variants') stockVariants(@Req() req:UserRequest,@Param('companyId') companyId:string,@Query('q') query?:string){
    return this.inventory.stockVariants(req.userId,companyId,query);
  }
  @Get(':companyId/warehouses') warehouses(@Req() req:UserRequest,@Param('companyId') companyId:string){
    return this.inventory.warehouses(req.userId,companyId);
  }
  @Post(':companyId/warehouses') createWarehouse(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreateWarehouseDto){
    return this.inventory.createWarehouse(req.userId,companyId,{...body,storefrontEnabled:body.storefrontEnabled??true});
  }
  @Get(':companyId/customers/:customerId/statement') statement(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('customerId') customerId:string,@Query() query:DateRangeDto){
    return this.customers.statement(req.userId,companyId,customerId,query.from,query.to);
  }
  @Get(':companyId/customers') customersList(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Query('q') query?:string,@Query('limit') limit?:string){
    return this.customers.list(req.userId,companyId,query,limit);
  }
  @Get(':companyId/bank-accounts') bankAccounts(@Req() req:UserRequest,@Param('companyId') companyId:string){
    return this.banks.list(req.userId,companyId);
  }
  @Post(':companyId/bank-accounts') createBankAccount(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Body() body:CreateBankAccountDto){
    return this.banks.create(req.userId,companyId,body);
  }
  @Patch(':companyId/bank-accounts/:bankAccountId') setBankAccountStatus(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('bankAccountId') bankAccountId:string,@Body() body:BankAccountStatusDto){
    return this.banks.setActive(req.userId,companyId,bankAccountId,body.isActive);
  }
  @Get(':companyId/wallet-accounts') walletAccounts(@Req() req:UserRequest,@Param('companyId') companyId:string){ return this.wallets.list(req.userId,companyId); }
  @Post(':companyId/wallet-accounts') createWalletAccount(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreateWalletAccountDto){ return this.wallets.create(req.userId,companyId,body); }
  @Patch(':companyId/wallet-accounts/:walletAccountId') setWalletAccountStatus(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('walletAccountId') walletAccountId:string,@Body() body:BankAccountStatusDto){ return this.wallets.setActive(req.userId,companyId,walletAccountId,body.isActive); }
  @Get(':companyId/accounts/:accountId/currencies') ledgerCurrencies(@Req() req:UserRequest,@Param('companyId') c:string,@Param('accountId') id:string){return this.accountCurrencies.list(req.userId,c,'ledger',id);}
  @Post(':companyId/accounts/:accountId/currencies') addLedgerCurrency(@Req() req:UserRequest,@Param('companyId') c:string,@Param('accountId') id:string,@Body() body:CurrencyDto){return this.accountCurrencies.add(req.userId,c,'ledger',id,body.currency);}
  @Get(':companyId/bank-accounts/:bankAccountId/currencies') bankCurrencies(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('bankAccountId') id:string){ return this.accountCurrencies.list(req.userId,companyId,'bank',id); }
  @Post(':companyId/bank-accounts/:bankAccountId/currencies') addBankCurrency(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('bankAccountId') id:string,@Body() body:CurrencyDto){ return this.accountCurrencies.add(req.userId,companyId,'bank',id,body.currency); }
  @Patch(':companyId/bank-accounts/:bankAccountId/currencies/:currency/status') removeBankCurrency(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('bankAccountId') id:string,@Param('currency') currency:string,@Body() body:BankAccountStatusDto){ if (body.isActive) return this.accountCurrencies.add(req.userId,companyId,'bank',id,currency); return this.accountCurrencies.remove(req.userId,companyId,'bank',id,currency); }
  @Get(':companyId/wallet-accounts/:walletAccountId/currencies') walletCurrencies(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('walletAccountId') id:string){ return this.accountCurrencies.list(req.userId,companyId,'wallet',id); }
  @Post(':companyId/wallet-accounts/:walletAccountId/currencies') addWalletCurrency(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('walletAccountId') id:string,@Body() body:CurrencyDto){ return this.accountCurrencies.add(req.userId,companyId,'wallet',id,body.currency); }
  @Patch(':companyId/wallet-accounts/:walletAccountId/currencies/:currency/status') removeWalletCurrency(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('walletAccountId') id:string,@Param('currency') currency:string,@Body() body:BankAccountStatusDto){ if (body.isActive) return this.accountCurrencies.add(req.userId,companyId,'wallet',id,currency); return this.accountCurrencies.remove(req.userId,companyId,'wallet',id,currency); }
  @Post(':companyId/credit-applications') applyCredit(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreditApplicationDto){
    return this.accounting.applyCredit(req.userId,companyId,body);
  }
  @Post(':companyId/credit-applications/:applicationId/decision') decideCredit(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('applicationId') applicationId:string,@Body() body:CreditDecisionDto){
    return this.accounting.reviewCredit(req.userId,companyId,applicationId,body.decision,body.limitMinor,body.termsDays);
  }
  @Post(':companyId/receipts') receipt(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:PaymentReceiptDto,
    @Headers('idempotency-key') key?:string){
    if(!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.accounting.recordReceipt(req.userId,companyId,{...body,idempotencyKey:key});
  }
  @Get(':companyId/invoices') openInvoices(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Query('q') query?:string,@Query('limit') limit?:string){
    return this.sales.openInvoices(req.userId,companyId,query??'',this.historyLimit(limit));
  }
  @Get(':companyId/invoice-report') invoiceReport(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Query('q') query?:string,@Query('customerId') customerId?:string,@Query('variantId') variantId?:string,
    @Query('from') from?:string,@Query('to') to?:string,@Query('paymentMethod') paymentMethod?:string,
    @Query('sourceType') sourceType?:string,@Query('limit') limit?:string){
    return this.sales.invoiceReport(req.userId,companyId,{query,customerId,variantId,from,to,paymentMethod,sourceType,limit:this.historyLimit(limit)});
  }
  @Post(':companyId/manual-invoices') manualInvoice(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Body() body:ManualSalesInvoiceDto,@Headers('idempotency-key') key?:string){
    if(!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.sales.createManualInvoice(req.userId,companyId,{...body,idempotencyKey:key});
  }
  @Get(':companyId/manual-sales/options') manualSalesOptions(@Req() req:UserRequest,@Param('companyId') companyId:string){
    return this.sales.manualInvoiceOptions(req.userId,companyId);
  }
  @Get(':companyId/invoices/:invoiceId') invoice(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('invoiceId') invoiceId:string){
    this.accounting.assertCompanyPermission(req.userId,companyId,'accounting:read');return this.sales.invoice(companyId,invoiceId);
  }
  @Get(':companyId/invoices/:invoiceId/electronic.json') @Header('Content-Type','application/json; charset=utf-8')
  electronicInvoice(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('invoiceId') invoiceId:string){
    this.accounting.assertCompanyPermission(req.userId,companyId,'accounting:read');
    const data=this.sales.invoice(companyId,invoiceId); return {documentType:'sales_invoice',schemaVersion:'1.0',invoice:data.invoice,lines:data.lines,taxes:data.taxes,discounts:data.discounts};
  }
  @Post(':companyId/invoices/:invoiceId/returns') returnInvoice(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('invoiceId') invoiceId:string,@Body() body:SalesReturnDto,@Headers('idempotency-key') key?:string){
    if(!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.sales.returnInvoice(req.userId,companyId,invoiceId,{...body,idempotencyKey:key});
  }
  @Get(':companyId/invoices/:invoiceId/print.pdf') @Header('Content-Type','application/pdf')
  async invoicePdf(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('invoiceId') invoiceId:string){
    this.accounting.assertCompanyPermission(req.userId,companyId,'accounting:read');return this.printing.invoicePdf(companyId,invoiceId);
  }
  @Get(':companyId/invoices/:invoiceId/print.escpos') @Header('Content-Type','application/vnd.alaber.escpos; charset=utf-8')
  invoiceThermal(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('invoiceId') invoiceId:string){
    this.accounting.assertCompanyPermission(req.userId,companyId,'accounting:read');return this.printing.invoiceThermal(companyId,invoiceId);
  }
  @Post(':companyId/warehouses/:warehouseId/inventory/receipts') stockReceipt(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('warehouseId') warehouseId:string,@Body() body:StockReceiptDto,@Headers('idempotency-key') key?:string){
    if(!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.inventory.receive(req.userId,companyId,warehouseId,{...body,idempotencyKey:key});
  }
  @Post(':companyId/warehouses/:warehouseId/inventory/adjustments/:variantId') adjustStock(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('warehouseId') warehouseId:string,@Param('variantId') variantId:string,@Body() body:StockAdjustmentDto,@Headers('idempotency-key') key?:string){
    if(!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.inventory.adjust(req.userId,companyId,warehouseId,{...body,variantId,idempotencyKey:key});
  }
  @Get(':companyId/warehouses/:warehouseId/inventory/movements') movements(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('warehouseId') warehouseId:string,@Query('limit') limit?:string){
    return this.inventory.movementHistory(req.userId,companyId,warehouseId,this.historyLimit(limit));
  }
  @Get(':companyId/warehouses/:warehouseId/inventory/audit') auditTrail(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('warehouseId') warehouseId:string,@Query('limit') limit?:string){
    return this.inventory.auditTrail(req.userId,companyId,warehouseId,this.historyLimit(limit));
  }
  private historyLimit(value?:string){
    if(value===undefined)return 100;
    if(!/^\d{1,3}$/.test(value))throw new BadRequestException('limit must be an integer between 1 and 200');
    const parsed=Number(value);
    if(parsed<1||parsed>200)throw new BadRequestException('limit must be an integer between 1 and 200');
    return parsed;
  }
}
