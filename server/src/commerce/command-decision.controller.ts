import { BadRequestException, Controller, Get, Header, NotFoundException, Param, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { aftercareInvoice } from '../accounting/aftercare-store';
import { decisionRow, publicDecision } from './command-decision';

@Controller('companies/:companyId/command-decisions')
@UseGuards(AccessTokenGuard)
export class CommandDecisionController {
 constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
 @Get(':family/:resourceId/:key')
 @Header('Cache-Control','no-store')
 @Header('Vary','Authorization')
 get(@Req() req:{userId:string},@Param('companyId') company:string,@Param('family') family:string,
  @Param('resourceId') resource:string,@Param('key') key:string,@Query('action') action:string){
  if(!['shipping','aftercare'].includes(family)||typeof action!=='string'||action.length>200||resource.length>160||
   !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key))throw new BadRequestException('Invalid decision locator');
  if(family==='shipping'){
   if(action!=='save')throw new BadRequestException('Invalid shipping action');
   this.accounting.assertCompanyPermission(req.userId,company,'companies:manage');
  }else{
   if(!/^(failed-delivery|refunds|refunds\/[A-Za-z0-9._:-]+\/events)$/.test(action))throw new BadRequestException('Invalid aftercare action');
   for(const p of ['orders:write','accounting:read'])this.accounting.assertCompanyPermission(req.userId,company,p);
   aftercareInvoice(this.store.database,this.accounting,req.userId,company,resource);
  }
  const scope={company,actor:req.userId,family:family as 'shipping'|'aftercare',resource,action,key};
  const row=decisionRow(this.store.database,scope);
  // Deliberately no no-effect assertion for 404: legacy, unsent and ambiguous requests stay held.
  if(!row)throw new NotFoundException('No terminal command evidence; retain original intent');
  return publicDecision(scope,row);
 }
}
