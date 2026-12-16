import { Controller, Get, Param, Query } from '@nestjs/common';
import { SearchService } from './search.service';
import { SearchQuery } from './search-query';
import { CatalogService } from '../catalog/catalog.service';

/// Public storefront projection only. Never returns customers/accounts/payments.
@Controller('store/:companyId/search')
export class StoreSearchController {
  constructor(private readonly search:SearchService,private readonly catalog:CatalogService){}
  @Get('products') products(@Param('companyId') company:string,@Query() query:SearchQuery) {
    return this.search.publicProducts(company,query);
  }
  @Get('details') details(@Param('companyId') company:string) {
    return this.search.publicDetails(company);
  }
  @Get('products/:id') product(@Param('companyId') company:string,@Param('id') id:string) {
    this.search.assertStoreProduct(company,id);
    // The global catalog's public detail policy remains authoritative; no drafts.
    return this.catalog.product(id,{companyId:company});
  }
}
