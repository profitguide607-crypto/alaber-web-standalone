import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database.module';
import { AuthModule } from '../auth/auth.module';
import { AccountingModule } from '../accounting/accounting.module';
import { CatalogService } from '../catalog/catalog.service';
import { SearchService } from './search.service';
import { SearchController } from './search.controller';
import { StoreSearchController } from './store-search.controller';

@Module({imports:[DatabaseModule,AuthModule,AccountingModule],
  providers:[SearchService,CatalogService],controllers:[SearchController,StoreSearchController],exports:[SearchService]})
export class SearchModule {}
