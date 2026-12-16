import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AccountingService } from '../accounting/accounting.service';
import { ConnectorSyncDto } from './connector.dto';
import { ConnectorService } from './connector.service';

@Controller('connectors/external')
@UseGuards(AccessTokenGuard)
export class ConnectorController {
  constructor(private readonly connector: ConnectorService, private readonly accounting: AccountingService) {}
  @Get('status') status(@Req() req: { userId: string }) { this.accounting.assertGlobalPermission(req.userId, 'companies:manage'); return this.connector.status(); }
  @Post('plan') plan(@Req() req: { userId: string }, @Body() body: ConnectorSyncDto) {
    this.accounting.assertGlobalPermission(req.userId, 'companies:manage');
    return this.connector.plan(body.operation, body.idempotencyKey, body.payloadJson);
  }
}
