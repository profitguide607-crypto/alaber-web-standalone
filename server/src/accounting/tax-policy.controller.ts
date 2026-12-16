import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AccountingService } from './accounting.service';
import { ApproveSalesTaxDto, CreateTaxRuleDto, UpdateTaxSettingsDto } from './tax-policy.dto';
import { TaxPolicyService } from './tax-policy.service';
type UserRequest={userId:string};
@Controller('companies/:companyId/tax')
@UseGuards(AccessTokenGuard)
export class TaxPolicyController {
  constructor(private readonly tax:TaxPolicyService,private readonly accounting:AccountingService){}
  @Get('settings') settings(@Req() req:UserRequest,@Param('companyId') companyId:string){return this.tax.settings(req.userId,companyId);}
  @Patch('settings') update(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:UpdateTaxSettingsDto){return this.tax.updateSettings(req.userId,companyId,body);}
  @Post('rules/:ruleId/approve') approve(@Req() req:UserRequest,@Param('companyId') companyId:string,@Param('ruleId') ruleId:string,@Body() body:ApproveSalesTaxDto){return this.tax.approveSalesRule(req.userId,companyId,ruleId,body.reason);}
  @Get('rules') rules(@Req() req:UserRequest,@Param('companyId') companyId:string){return this.tax.rules(req.userId,companyId);}
  @Post('rules') add(@Req() req:UserRequest,@Param('companyId') companyId:string,@Body() body:CreateTaxRuleDto){return this.tax.addRule(req.userId,companyId,body);}
}
