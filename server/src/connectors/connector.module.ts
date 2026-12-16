import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AccountingModule } from '../accounting/accounting.module';
import { ConnectorController } from './connector.controller';
import { ConnectorService } from './connector.service';

@Module({ imports: [AuthModule, AccountingModule], controllers: [ConnectorController], providers: [ConnectorService], exports: [ConnectorService] })
export class ConnectorModule {}
