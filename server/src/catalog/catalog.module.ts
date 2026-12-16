import { StorefrontController, StorefrontService } from './storefront.controller';
import { Module } from '@nestjs/common';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { CatalogAdminService } from './catalog-admin.service';
import { CatalogImageService } from './catalog-image.service';
import { CatalogUploadService } from './catalog-upload.service';
import { AccountingModule } from '../accounting/accounting.module';
import { AuthModule } from '../auth/auth.module';

@Module({ imports:[AccountingModule,AuthModule],controllers: [CatalogController,StorefrontController], providers: [StorefrontService,CatalogService,CatalogAdminService,CatalogImageService,CatalogUploadService], exports: [CatalogAdminService,CatalogImageService] })
export class CatalogModule {}
