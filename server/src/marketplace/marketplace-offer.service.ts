import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { CreateOfferDto, EvaluateOffersDto, OfferCartLineDto, OfferQueryDto } from './marketplace-offer.dto';

const SUPPORTED = new Set(['percent', 'fixed', 'bogo', 'bundle', 'quantity_tier', 'coupon', 'time_deal', 'free_shipping', 'price_match', 'make_an_offer']);
type OfferRow = Record<string, unknown> & { id: string; offer_type: string; stackable: number; funding_party: string };

type Scope = { variantIds?: string[]; listingIds?: string[]; categoryIds?: string[]; minSubtotalMinor?: number };

@Injectable()
export class MarketplaceOfferService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}

  list(userId: string, companyId: string, query: OfferQueryDto) {
    this.manage(userId, companyId);
    const filters = ['o.company_id=?'];
    const values: (string | number)[] = [companyId];
    if (query.status) { filters.push('o.status=?'); values.push(query.status); }
    if (query.listingId) { filters.push('o.listing_id=?'); values.push(query.listingId); }
    const limit = query.limit ?? 50;
    return this.db.prepare(`SELECT o.*,l.external_listing_id,l.listing_mode FROM marketplace_offers o
      LEFT JOIN marketplace_listings l ON l.id=o.listing_id WHERE ${filters.join(' AND ')}
      ORDER BY o.created_at DESC LIMIT ?`).all(...values, limit);
  }

  create(userId: string, companyId: string, input: CreateOfferDto) {
    this.manage(userId, companyId);
    this.validateDefinition(input);
    if (input.listingId && !this.db.prepare('SELECT 1 FROM marketplace_listings WHERE id=? AND company_id=?').get(input.listingId, companyId)) {
      throw new NotFoundException('Listing not found in company');
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO marketplace_offers(id,company_id,listing_id,offer_type,value_minor,value_bps,currency,
      scope_json,eligibility_json,funding_party,stackable,max_redemptions,starts_at,ends_at,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, companyId, input.listingId ?? null, input.offerType, input.valueMinor ?? null, input.valueBps ?? null,
      input.currency?.toUpperCase() ?? null, JSON.stringify(input.scope ?? {}), JSON.stringify(input.eligibility ?? {}),
      input.fundingParty, input.stackable ? 1 : 0, input.maxRedemptions ?? null, input.startsAt ?? null, input.endsAt ?? null, userId,
    );
    this.accounting.audit(userId, 'marketplace.offer_created', 'marketplace_offer', id, { companyId, offerType: input.offerType });
    return this.db.prepare('SELECT * FROM marketplace_offers WHERE id=?').get(id);
  }

  activate(userId: string, companyId: string, offerId: string) {
    this.approve(userId, companyId);
    const offer = this.offer(companyId, offerId);
    const approval = this.db.prepare(`SELECT 1 FROM marketplace_approval_cases WHERE company_id=? AND entity_type='offer'
      AND entity_id=? AND status='approved' LIMIT 1`).get(companyId, offerId);
    if (!approval) throw new ConflictException('Offer requires an approved offer approval case');
    const startsAt = offer.starts_at as string | null;
    const status = startsAt && startsAt > new Date().toISOString() ? 'scheduled' : 'active';
    this.db.prepare('UPDATE marketplace_offers SET status=? WHERE id=? AND company_id=?').run(status, offerId, companyId);
    this.accounting.audit(userId, 'marketplace.offer_activated', 'marketplace_offer', offerId, { companyId, status });
    return this.offer(companyId, offerId);
  }

  evaluate(userId: string, companyId: string, input: EvaluateOffersDto) {
    this.manage(userId, companyId);
    return this.evaluateCore(companyId, input);
  }

  evaluateForCheckout(companyId: string, input: EvaluateOffersDto) {
    return this.evaluateCore(companyId, input);
  }

  commitForOrder(companyId: string, orderId: string, customerId: string, evaluation: ReturnType<MarketplaceOfferService['evaluateCore']>) {
    for (const selected of evaluation.selected) {
      const offerId = String(selected.offerId);
      const discountMinor = Number(selected.discountMinor);
      const offer = this.offer(companyId, offerId);
      this.db.prepare(`INSERT INTO order_offer_lines(id,order_id,offer_id,discount_minor,currency,funding_party)
        VALUES(?,?,?,?,?,?)`).run(randomUUID(), orderId, offerId, discountMinor, evaluation.currency, offer.funding_party);
      this.db.prepare(`INSERT INTO marketplace_offer_redemptions(id,company_id,offer_id,order_id,customer_id,idempotency_key,
        discount_minor,currency,status,committed_at) VALUES(?,?,?,?,?,?,?,?, 'committed',strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
        .run(randomUUID(), companyId, offerId, orderId, customerId, orderId, discountMinor, evaluation.currency);
    }
    return evaluation.selected.length;
  }

  private evaluateCore(companyId: string, input: EvaluateOffersDto) {
    if (!Number.isSafeInteger(input.subtotalMinor) || input.subtotalMinor < 0) throw new BadRequestException('Invalid subtotal');
    if (!input.lines?.length) throw new BadRequestException('At least one cart line is required');
    const asOf = input.asOf ? new Date(input.asOf) : new Date();
    if (Number.isNaN(asOf.getTime())) throw new BadRequestException('Invalid evaluation timestamp');
    const offers = this.db.prepare(`SELECT * FROM marketplace_offers WHERE company_id=? AND status IN ('active','scheduled')
      AND (starts_at IS NULL OR starts_at<=?) AND (ends_at IS NULL OR ends_at>?) ORDER BY created_at`).all(companyId, asOf.toISOString(), asOf.toISOString()) as OfferRow[];
    const accepted: Array<Record<string, unknown>> = [];
    const rejected: Array<Record<string, unknown>> = [];
    for (const offer of offers) {
      const result = this.discount(offer, input, asOf);
      if (result.reason) rejected.push({ offerId: offer.id, reason: result.reason });
      else accepted.push({ offerId: offer.id, offerType: offer.offer_type, discountMinor: result.discount, fundingParty: offer.funding_party, stackable: offer.stackable === 1, freeShipping: result.freeShipping === true });
    }
    accepted.sort((a, b) => Number(b.discountMinor) - Number(a.discountMinor));
    const selected: Array<Record<string, unknown>> = [];
    let totalDiscount = 0;
    for (const offer of accepted) {
      if (selected.length && offer.stackable !== true) continue;
      if (selected.some((item) => item.stackable !== true)) continue;
      const remaining = input.subtotalMinor - totalDiscount;
      const discount = Math.min(remaining, Number(offer.discountMinor));
      if (discount <= 0 && offer.freeShipping !== true) continue;
      selected.push({ ...offer, discountMinor: discount });
      totalDiscount += discount;
    }
    return {
      currency: input.currency.toUpperCase(),
      subtotalMinor: input.subtotalMinor,
      discountMinor: totalDiscount,
      totalMinor: input.subtotalMinor - totalDiscount,
      freeShipping: selected.some((item) => item.freeShipping === true),
      selected,
      rejected,
      evaluatedAt: asOf.toISOString(),
    };
  }

  private discount(offer: OfferRow, input: EvaluateOffersDto, asOf: Date) {
    if (!SUPPORTED.has(offer.offer_type)) return { reason: 'offer_type_requires_specialized_flow' };
    if (offer.funding_party === 'unknown') return { reason: 'funding_party_unknown' };
    if (offer.currency && offer.currency !== input.currency.toUpperCase()) return { reason: 'currency_mismatch' };
    if (offer.max_redemptions && this.used(offer.id) >= Number(offer.max_redemptions)) return { reason: 'redemption_limit_reached' };
    const scope = this.json<Scope>(offer.scope_json, {});
    const matchingLines = this.matchingLines(scope, input.lines);
    const scopedLines = offer.listing_id ? matchingLines.filter((line) => line.listingId === offer.listing_id) : matchingLines;
    if (!scopedLines.length) return { reason: 'scope_does_not_match' };
    if (scope.minSubtotalMinor !== undefined && input.subtotalMinor < scope.minSubtotalMinor) return { reason: 'minimum_subtotal_not_met' };
    const eligibility = this.json<{ couponCode?: string; minQuantity?: number }>(offer.eligibility_json, {});
    if (eligibility.couponCode && eligibility.couponCode !== input.couponCode) return { reason: 'coupon_required_or_invalid' };
    const quantity = scopedLines.reduce((sum, line) => sum + line.quantity, 0);
    if (eligibility.minQuantity && quantity < eligibility.minQuantity) return { reason: 'minimum_quantity_not_met' };
    if (offer.offer_type === 'free_shipping') return { discount: 0, freeShipping: true };
    if (offer.offer_type === 'bogo') return { discount: this.bogoDiscount(offer, input) };
    if (offer.offer_type === 'bundle') return { discount: this.bundleDiscount(offer, input) };
    if (offer.offer_type === 'price_match') return { discount: this.priceMatchDiscount(offer, scopedLines) };
    if (offer.offer_type === 'make_an_offer') return { discount: this.makeOfferDiscount(offer, input) };
    if (offer.offer_type === 'quantity_tier') return { discount: this.tierDiscount(offer, quantity, input.subtotalMinor) };
    if (offer.offer_type === 'percent' || offer.offer_type === 'time_deal') {
      return { discount: Math.floor(this.linesSubtotal(scopedLines) * Number(offer.value_bps ?? 0) / 10000) };
    }
    if (offer.offer_type === 'coupon') {
      const eligibleSubtotal = this.linesSubtotal(scopedLines);
      return { discount: offer.value_bps ? Math.floor(eligibleSubtotal * Number(offer.value_bps) / 10000) : Math.min(eligibleSubtotal, Number(offer.value_minor ?? 0)) };
    }
    return { discount: Math.min(input.subtotalMinor, Number(offer.value_minor ?? 0)) };
  }

  private tierDiscount(offer: OfferRow, quantity: number, subtotal: number) {
    const scope = this.json<{ tiers?: Array<{ minUnits: number; valueBps?: number; valueMinor?: number }> }>(offer.scope_json, {});
    const tier = (scope.tiers ?? []).filter((item) => item.minUnits <= quantity).sort((a, b) => b.minUnits - a.minUnits)[0];
    if (!tier) return 0;
    if (tier.valueBps !== undefined) return Math.floor(subtotal * tier.valueBps / 10000);
    return Math.min(subtotal, tier.valueMinor ?? 0);
  }

  private bogoDiscount(offer: OfferRow, input: EvaluateOffersDto) {
    const scope = this.json<{ buyVariantId?: string; getVariantId?: string; buyQuantity?: number; getQuantity?: number }>(offer.scope_json, {});
    if (!scope.buyVariantId || !scope.getVariantId) return 0;
    const buy = input.lines.find((line) => line.variantId === scope.buyVariantId);
    const get = input.lines.find((line) => line.variantId === scope.getVariantId);
    if (!buy || !get) return 0;
    const buyQuantity = Math.max(1, scope.buyQuantity ?? 1); const getQuantity = Math.max(1, scope.getQuantity ?? 1);
    const bundles = Math.floor(buy.quantity / buyQuantity);
    return Math.min(get.quantity, bundles * getQuantity) * get.unitPriceMinor;
  }

  private bundleDiscount(offer: OfferRow, input: EvaluateOffersDto) {
    const scope = this.json<{ components?: Array<{ variantId: string; quantity: number }>; bundlePriceMinor?: number }>(offer.scope_json, {});
    if (!scope.components?.length || scope.bundlePriceMinor === undefined) return 0;
    const available = scope.components.map((component) => Math.floor((input.lines.find((item) => item.variantId === component.variantId)?.quantity ?? 0) / component.quantity));
    const bundles = Math.min(...available);
    if (bundles <= 0) return 0;
    const regular = scope.components.reduce((sum, component) => sum + (input.lines.find((item) => item.variantId === component.variantId)?.unitPriceMinor ?? 0) * component.quantity, 0);
    return Math.min(input.subtotalMinor, bundles * Math.max(0, regular - scope.bundlePriceMinor));
  }

  private priceMatchDiscount(offer: OfferRow, lines: OfferCartLineDto[]) {
    const scope = this.json<{ competitorPriceMinor?: number; maxDiscountMinor?: number }>(offer.scope_json, {});
    if (scope.competitorPriceMinor === undefined) return 0;
    const current = lines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0);
    const competitor = lines.reduce((sum, line) => sum + scope.competitorPriceMinor! * line.quantity, 0);
    const discount = Math.max(0, current - competitor);
    return scope.maxDiscountMinor === undefined ? discount : Math.min(discount, scope.maxDiscountMinor);
  }

  private makeOfferDiscount(offer: OfferRow, input: EvaluateOffersDto) {
    if (input.proposedTotalMinor === undefined || input.proposedTotalMinor > input.subtotalMinor) return 0;
    const minimum = this.json<{ minAcceptableMinor?: number }>(offer.scope_json, {}).minAcceptableMinor;
    if (minimum !== undefined && input.proposedTotalMinor < minimum) return 0;
    return input.subtotalMinor - input.proposedTotalMinor;
  }

  private matchingLines(scope: Scope, lines: OfferCartLineDto[]) {
    return lines.filter((line) => (!scope.variantIds?.length || scope.variantIds.includes(line.variantId)) &&
      (!scope.listingIds?.length || (line.listingId && scope.listingIds.includes(line.listingId))) &&
      (!scope.categoryIds?.length || (line.categoryId && scope.categoryIds.includes(line.categoryId))));
  }

  private linesSubtotal(lines: OfferCartLineDto[]) {
    return lines.reduce((sum, line) => sum + line.unitPriceMinor * line.quantity, 0);
  }

  private validateDefinition(input: CreateOfferDto) {
    const needsBps = ['percent', 'time_deal'].includes(input.offerType);
    const needsMinor = ['fixed'].includes(input.offerType);
    if (needsBps && (!input.valueBps || input.valueBps > 10000)) throw new BadRequestException('This offer requires valueBps between 1 and 10000');
    if (needsMinor && (input.valueMinor === undefined || input.valueMinor < 0)) throw new BadRequestException('This offer requires valueMinor');
    if (input.offerType === 'coupon' && input.valueBps === undefined && input.valueMinor === undefined) throw new BadRequestException('Coupon requires valueBps or valueMinor');
    if (input.offerType === 'quantity_tier' && !Array.isArray(input.scope?.tiers)) throw new BadRequestException('Quantity tier requires scope.tiers');
    if (input.offerType === 'bogo' && (!input.scope?.buyVariantId || !input.scope?.getVariantId)) throw new BadRequestException('BOGO requires buyVariantId and getVariantId');
    if (input.offerType === 'bundle' && (!Array.isArray(input.scope?.components) || input.scope?.bundlePriceMinor === undefined)) throw new BadRequestException('Bundle requires components and bundlePriceMinor');
    if (input.offerType === 'price_match' && input.scope?.competitorPriceMinor === undefined) throw new BadRequestException('Price match requires competitorPriceMinor');
    if (input.offerType === 'make_an_offer' && input.scope?.minAcceptableMinor === undefined) throw new BadRequestException('Make an offer requires minAcceptableMinor');
    if (input.startsAt && Number.isNaN(new Date(input.startsAt).getTime())) throw new BadRequestException('Invalid startsAt');
    if (input.endsAt && Number.isNaN(new Date(input.endsAt).getTime())) throw new BadRequestException('Invalid endsAt');
    if (input.startsAt && input.endsAt && input.startsAt >= input.endsAt) throw new BadRequestException('Offer end must be after start');
  }

  private offer(companyId: string, id: string) {
    const result = this.db.prepare('SELECT * FROM marketplace_offers WHERE id=? AND company_id=?').get(id, companyId) as OfferRow | undefined;
    if (!result) throw new NotFoundException('Offer not found');
    return result;
  }

  private used(offerId: string) {
    return (this.db.prepare(`SELECT count(*) AS n FROM marketplace_offer_redemptions WHERE offer_id=? AND status IN ('reserved','committed')`).get(offerId) as { n: number }).n;
  }

  private json<T>(value: unknown, fallback: T): T {
    try { return JSON.parse(String(value ?? '{}')) as T; } catch { return fallback; }
  }

  private manage(userId: string, companyId: string) { this.accounting.assertCompanyPermission(userId, companyId, 'marketplace:manage'); }
  private approve(userId: string, companyId: string) { this.accounting.assertCompanyPermission(userId, companyId, 'marketplace:approve'); }
  private get db() { return this.store.database; }
}
