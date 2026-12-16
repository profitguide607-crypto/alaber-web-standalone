import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { SearchService } from './search.service';
import { SearchQuery } from './search-query';

@Controller('companies/:companyId/search')
@UseGuards(AccessTokenGuard)
export class SearchController {
  constructor(private readonly search:SearchService){}
  @Get() all(@Req() req:{userId:string},@Param('companyId') company:string,@Query() query:SearchQuery) {
    return this.search.search(req.userId,company,query);
  }
  // Concrete allowlisted topics resolve to separate endpoints:
  // /products, /cash-customers, /credit-customers, /suppliers, /banks, etc.
  @Get(':topic') topic(@Req() req:{userId:string},@Param('companyId') company:string,
    @Param('topic') topic:string,@Query() query:SearchQuery) {
    return this.search.search(req.userId,company,query,topic);
  }
}
