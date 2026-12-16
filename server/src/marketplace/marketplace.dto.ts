import { IsIn, IsInt, IsOptional, IsString, IsUrl, Max, MaxLength, Min } from 'class-validator';

export class CreateSourceDto {
  @IsString() @MaxLength(80) code!: string;
  @IsString() @MaxLength(160) name!: string;
  @IsIn(['direct_supplier','marketplace','b2b_wholesale','dropship','brand_wholesale','broker_network']) sourceType!: string;
  @IsOptional() @IsUrl({ require_tld: false }) baseUrl?: string;
  @IsOptional() @IsString() @MaxLength(2) countryCode?: string;
}

export class CreatePartnerDto {
  @IsOptional() @IsString() sourceId?: string;
  @IsString() @MaxLength(200) displayName!: string;
  @IsOptional() @IsString() @MaxLength(240) legalName?: string;
  @IsIn(['supplier','brand','broker','agent','sales_rep','consignment_owner','marketplace_operator']) partnerType!: string;
  @IsOptional() @IsString() @MaxLength(2) countryCode?: string;
  @IsOptional() contactJson?: Record<string, unknown>;
}

export class CreateListingDto {
  @IsOptional() @IsString() sourceId?: string;
  @IsString() partnerId!: string;
  @IsOptional() @IsString() variantId?: string;
  @IsOptional() @IsString() externalListingId?: string;
  @IsOptional() @IsUrl({ require_tld: false }) sourceUrl?: string;
  @IsIn(['direct','ready_to_ship','rfq','dropship','consignment','wholesale','agent_offer']) listingMode!: string;
  @IsIn(['supplier','retailer','platform','third_party']) fulfillmentMode!: string;
  @IsOptional() @IsIn(['new','used','refurbished','custom','consignment']) condition?: string;
  @IsOptional() @IsString() @MaxLength(3) currency?: string;
  @IsOptional() @IsInt() @Min(1) minUnits?: number;
  @IsOptional() @IsInt() @Min(0) minValueMinor?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3650) leadTimeDays?: number;
  @IsOptional() @IsIn(['unsupported','unknown','optional_lot_level','required_for_category']) expiryCapability?: string;
  @IsOptional() sourceFactsJson?: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(120) sourcePolicyVersion?: string;
  @IsOptional() @IsUrl({ require_tld: false }) evidenceUrl?: string;
}

export class ListingQueryDto {
  @IsOptional() @IsString() sourceId?: string;
  @IsOptional() @IsString() partnerType?: string;
  @IsOptional() @IsIn(['direct','ready_to_ship','rfq','dropship','consignment','wholesale','agent_offer']) listingMode?: string;
  @IsOptional() @IsIn(['supplier','retailer','platform','third_party']) fulfillmentMode?: string;
  @IsOptional() @IsInt() @Min(1) minUnits?: number;
  @IsOptional() @IsInt() @Min(0) maxUnits?: number;
  @IsOptional() @IsIn(['draft','pending_approval','active','paused','rejected','retired']) status?: string;
  @IsOptional() @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsInt() @Min(0) offset?: number;
}
