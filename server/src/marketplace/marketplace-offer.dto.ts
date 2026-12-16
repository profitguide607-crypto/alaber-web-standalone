import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateOfferDto {
  @IsOptional() @IsString() listingId?: string;
  @IsIn(['percent', 'fixed', 'bogo', 'bundle', 'quantity_tier', 'coupon', 'time_deal', 'free_shipping', 'price_match', 'make_an_offer']) offerType!: string;
  @IsOptional() @IsInt() @Min(0) valueMinor?: number;
  @IsOptional() @IsInt() @Min(1) @Max(10000) valueBps?: number;
  @IsOptional() currency?: string;
  @IsOptional() scope?: Record<string, unknown>;
  @IsOptional() eligibility?: Record<string, unknown>;
  @IsIn(['retailer', 'supplier', 'platform', 'shared', 'unknown']) fundingParty!: string;
  @IsOptional() @IsBoolean() stackable?: boolean;
  @IsOptional() @IsInt() @Min(1) maxRedemptions?: number;
  @IsOptional() @IsString() startsAt?: string;
  @IsOptional() @IsString() endsAt?: string;
}

export class OfferCartLineDto {
  @IsString() variantId!: string;
  @IsInt() @Min(1) quantity!: number;
  @IsInt() @Min(0) unitPriceMinor!: number;
  @IsOptional() @IsString() listingId?: string;
  @IsOptional() @IsString() categoryId?: string;
}

export class EvaluateOffersDto {
  @IsString() currency!: string;
  @IsInt() @Min(0) subtotalMinor!: number;
  @IsOptional() @IsString() customerId?: string;
  @IsOptional() @IsString() couponCode?: string;
  @IsOptional() @IsString() asOf?: string;
  @IsOptional() @IsInt() @Min(0) proposedTotalMinor?: number;
  lines!: OfferCartLineDto[];
}

export class OfferQueryDto {
  @IsOptional() @IsIn(['draft', 'pending_approval', 'scheduled', 'active', 'paused', 'expired', 'cancelled']) status?: string;
  @IsOptional() @IsString() listingId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) limit?: number;
}
