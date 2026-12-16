import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CreateListingDto, CreatePartnerDto, CreateSourceDto, ListingQueryDto } from './marketplace.dto';
import { CreateOfferDto, EvaluateOffersDto, OfferQueryDto } from './marketplace-offer.dto';
import { MarketplaceOfferService } from './marketplace-offer.service';
import { CommissionQueryDto, CreateCommissionRuleDto } from './marketplace-commission.dto';
import { MarketplaceCommissionService } from './marketplace-commission.service';
import { MarketplaceService } from './marketplace.service';

type UserRequest = { userId: string };

@Controller('marketplace/companies/:companyId')
@UseGuards(AccessTokenGuard)
export class MarketplaceController {
  constructor(private readonly marketplace: MarketplaceService, private readonly offers: MarketplaceOfferService, private readonly commissions: MarketplaceCommissionService) {}

  @Get('sources') sources(@Req() req: UserRequest, @Param('companyId') companyId: string) {
    return this.marketplace.sources(req.userId, companyId);
  }

  @Post('sources') createSource(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreateSourceDto) {
    return this.marketplace.createSource(req.userId, companyId, body);
  }

  @Get('partners') partners(@Req() req: UserRequest, @Param('companyId') companyId: string) {
    return this.marketplace.partners(req.userId, companyId);
  }

  @Post('partners') createPartner(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreatePartnerDto) {
    return this.marketplace.createPartner(req.userId, companyId, body);
  }

  @Get('listings') listings(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: ListingQueryDto) {
    return this.marketplace.listings(req.userId, companyId, query);
  }

  @Post('listings') createListing(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreateListingDto) {
    return this.marketplace.createListing(req.userId, companyId, body);
  }

  @Post('approvals/:entityType/:entityId') submitApproval(
    @Req() req: UserRequest,
    @Param('companyId') companyId: string,
    @Param('entityType') entityType: string,
    @Param('entityId') entityId: string,
    @Body() body: { approvalType: string; evidence?: Record<string, unknown> },
  ) {
    return this.marketplace.submitApproval(req.userId, companyId, entityType, entityId, body.approvalType, body.evidence);
  }

  @Get('approvals') approvals(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query('status') status?: string) {
    return this.marketplace.approvals(req.userId, companyId, status);
  }

  @Get('offers') offersList(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: OfferQueryDto) {
    return this.offers.list(req.userId, companyId, query);
  }

  @Post('offers') createOffer(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreateOfferDto) {
    return this.offers.create(req.userId, companyId, body);
  }

  @Post('offers/:offerId/activate') activateOffer(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('offerId') offerId: string) {
    return this.offers.activate(req.userId, companyId, offerId);
  }

  @Post('offers/evaluate') evaluateOffers(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: EvaluateOffersDto) {
    return this.offers.evaluate(req.userId, companyId, body);
  }

  @Get('commission-rules') commissionRules(@Req() req: UserRequest, @Param('companyId') companyId: string, @Query() query: CommissionQueryDto) {
    return this.commissions.list(req.userId, companyId, query);
  }

  @Post('commission-rules') createCommissionRule(@Req() req: UserRequest, @Param('companyId') companyId: string, @Body() body: CreateCommissionRuleDto) {
    return this.commissions.create(req.userId, companyId, body);
  }

  @Post('commission-rules/:ruleId/activate') activateCommissionRule(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('ruleId') ruleId: string) {
    return this.commissions.activate(req.userId, companyId, ruleId);
  }

  @Post('commission-rules/simulate/:orderId') simulateCommission(@Req() req: UserRequest, @Param('companyId') companyId: string, @Param('orderId') orderId: string) {
    return this.commissions.simulate(req.userId, companyId, orderId);
  }
}
