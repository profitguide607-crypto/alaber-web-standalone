import { Body, Controller, Delete, Get, Header, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CostCenterService } from './cost-centers.service';
import { SalesTaxReportService } from './sales-tax-report.service';
import { FinancialReportingService } from './financial-reporting.service';
import { AssignWarehouseCostCenterDto, BalanceSheetReportDto, CompanyBalanceSheetDto, ConsolidatedRangeDto, CreateCostCenterDto, ReportRangeDto } from './reporting.dto';

type UserRequest={userId:string};
@Controller('companies')
@UseGuards(AccessTokenGuard)
export class CostCenterController {
  constructor(private readonly centers:CostCenterService,private readonly reports:FinancialReportingService){}
  @Get(':companyId/cost-centers') list(@Req() req:UserRequest,@Param('companyId') companyId:string){return this.centers.list(req.userId,companyId);}
  @Post(':companyId/cost-centers') create(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreateCostCenterDto){
    return this.centers.create(req.userId,companyId,body);
  }
  @Patch(':companyId/warehouses/:warehouseId/cost-center') assignWarehouse(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('warehouseId') warehouseId:string,@Body() body:AssignWarehouseCostCenterDto){
    return this.centers.assignWarehouse(req.userId,companyId,warehouseId,body.costCenterId);
  }
  @Post(':companyId/cost-centers/:centerId/access/:userId') grant(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('centerId') centerId:string,@Param('userId') userId:string){return this.centers.grantAccess(req.userId,companyId,centerId,userId);}
  @Delete(':companyId/cost-centers/:centerId/access/:userId') revoke(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('centerId') centerId:string,@Param('userId') userId:string){return this.centers.revokeAccess(req.userId,companyId,centerId,userId);}
  @Get(':companyId/reports/cost-centers/:centerId/trial-balance') trialBalance(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('centerId') centerId:string,@Query() query:ReportRangeDto){
    return this.reports.trialBalance(req.userId,[companyId],query.from,query.to,query.reportCurrency,centerId,query.customerId);
  }
  @Get(':companyId/reports/cost-centers/:centerId/profit-and-loss') profitAndLoss(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('centerId') centerId:string,@Query() query:ReportRangeDto){
    return this.reports.profitAndLoss(req.userId,[companyId],query.from,query.to,query.reportCurrency,centerId,query.customerId);
  }
  @Get(':companyId/reports/cost-centers/:centerId/balance-sheet') centerBalanceSheet(@Req() req:UserRequest,@Param('companyId') companyId:string,
    @Param('centerId') centerId:string,@Query() query:CompanyBalanceSheetDto){
    return this.reports.balanceSheet(req.userId,[companyId],query.asOf,query.reportCurrency,centerId,query.customerId);
  }
}

@Controller('reports/consolidated')
@UseGuards(AccessTokenGuard)
export class ConsolidatedReportsController {
  constructor(private readonly reports:FinancialReportingService,private readonly taxes:SalesTaxReportService){}
  @Get('sales-tax') salesTax(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    return this.taxes.report(req.userId,this.companies(query.companies),query.from,query.to,query.reportCurrency,query.costCenterId,query.customerId);
  }
  @Get('sales-tax/export') @Header('Content-Type','text/csv; charset=utf-8') @Header('Content-Disposition','attachment; filename="sales-tax.csv"') salesTaxCsv(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    return csv(['companyId','documentId','entryId','occurredAt','documentType','currency','netSalesMinor','discountMinor','expectedTaxMinor','ledgerTaxMinor','reconciliationDifferenceMinor','reviewRequired','reconciled'],this.salesTax(req,query).rows);
  }
  @Get('trial-balance') trialBalance(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    return this.reports.trialBalance(req.userId,this.companies(query.companies),query.from,query.to,query.reportCurrency,query.costCenterId,query.customerId);
  }
  @Get('profit-and-loss') profitAndLoss(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    return this.reports.profitAndLoss(req.userId,this.companies(query.companies),query.from,query.to,query.reportCurrency,query.costCenterId,query.customerId);
  }
  @Get('balance-sheet') balanceSheet(@Req() req:UserRequest,@Query() query:BalanceSheetReportDto){
    return this.reports.balanceSheet(req.userId,this.companies(query.companies),query.asOf,query.reportCurrency,query.costCenterId,query.customerId);
  }
  @Get('trial-balance/export') @Header('Content-Type','text/csv; charset=utf-8') @Header('Content-Disposition','attachment; filename="trial-balance.csv"') trialBalanceCsv(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    const report=this.trialBalance(req,query);return csv(['code','nameAr','nameEn','accountType','debitMinor','creditMinor'],report.rows);
  }
  @Get('profit-and-loss/export') @Header('Content-Type','text/csv; charset=utf-8') @Header('Content-Disposition','attachment; filename="profit-and-loss.csv"') profitAndLossCsv(@Req() req:UserRequest,@Query() query:ConsolidatedRangeDto){
    const report=this.profitAndLoss(req,query);return csv(['code','nameAr','nameEn','accountType','amountMinor'],report.rows);
  }
  @Get('balance-sheet/export') @Header('Content-Type','text/csv; charset=utf-8') @Header('Content-Disposition','attachment; filename="balance-sheet.csv"') balanceSheetCsv(@Req() req:UserRequest,@Query() query:BalanceSheetReportDto){
    const report=this.balanceSheet(req,query);return csv(['code','nameAr','nameEn','accountType','balanceMinor'],report.rows);
  }
  private companies(value:string){return value.split(',').map(companyId=>companyId.trim());}
}

export function csv(columns:string[],rows:Record<string,unknown>[]){
  const safe=(value:unknown)=>{
    const text=String(value??'');
    return typeof value==='string'&&/^[\u0000-\u0020]*[=+\-@]/.test(text)?`'${text}`:text;
  };
  const quote=(value:unknown)=>`"${safe(value).replaceAll('"','""')}"`;
  return [columns.map(quote).join(','),...rows.map(row=>columns.map(column=>quote(row[column])).join(','))].join('\n')+'\n';
}
