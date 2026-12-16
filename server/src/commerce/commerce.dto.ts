import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class AddressDto {
  @IsString() @MinLength(2) @MaxLength(120) recipient!: string;
  @IsString() @Matches(/^(?:\+?[1-9]\d{6,14}|[^\s@]+@[^\s@]+\.[^\s@]+)$/) @MaxLength(254) phone!: string;
  @IsString() @Matches(/^[A-Za-z]{2}$/) countryCode!: string;
  @IsString() @MinLength(2) @MaxLength(100) city!: string;
  @IsString() @MinLength(5) @MaxLength(500) addressLine!: string;
}

export class CartItemDto {
  @IsString() @MinLength(1) @MaxLength(80) variantId!: string;
  @IsInt() @Min(1) @Max(100) quantity!: number;
  @IsString() @MinLength(1) @MaxLength(80) companyId!: string;
  @IsString() @MinLength(1) @MaxLength(80) warehouseId!: string;
}

export class ReviewedCheckoutItemDto {
  @IsString() @MinLength(1) @MaxLength(80) variantId!: string;
  @IsInt() @Min(1) @Max(100) quantity!: number;
}

export class ReviewedPriceDto {
  @IsInt() @Min(0) subtotalMinor!: number;
  @IsInt() @Min(0) totalMinor!: number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
}

export class ReviewedDeliveryDto {
  @IsString() @MinLength(1) @MaxLength(160) id!:string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) revision!:number;
}
export class CheckoutQuoteDto {
  @IsString() @MinLength(1) @MaxLength(80) companyId!:string;
  @IsString() @MinLength(1) @MaxLength(80) warehouseId!:string;
  @IsDefined() @ValidateNested() @Type(()=>ReviewedDeliveryDto) delivery!:ReviewedDeliveryDto;
  @IsOptional() @IsString() @MaxLength(80) couponCode?:string;
}
export class CheckoutDto {
  @IsOptional() @ValidateNested() @Type(()=>ReviewedDeliveryDto) delivery?:ReviewedDeliveryDto;
  @IsOptional() @IsString() @Matches(/^[a-f0-9]{64}$/) reviewedQuoteHash?:string;
  @IsOptional() @IsString() @Matches(/^[a-f0-9]{64}$/) cartRevision?:string;
  @IsOptional() @IsIn(['on_receipt_v1']) recognitionPolicy?:string;
  @IsString() @MinLength(1) @MaxLength(80) addressId!: string;
  @IsString() @MinLength(1) @MaxLength(80) companyId!: string;
  @IsString() @MinLength(1) @MaxLength(80) warehouseId!: string;
  @IsOptional() @IsString() @Matches(/^[A-Z]{3}$/) quoteCurrency?:string;
  @IsOptional() @IsString() @MaxLength(80) couponCode?:string;
  @IsOptional() @ValidateNested() @Type(() => ReviewedPriceDto) reviewedPrice?: ReviewedPriceDto;
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100)
  @ValidateNested({ each: true }) @Type(() => ReviewedCheckoutItemDto)
  reviewedItems?: ReviewedCheckoutItemDto[];
}

export class OrderStatusDto {
  @IsString() @MinLength(1) @MaxLength(20) status!: string;
}

export class ShipmentStatusDto {
  @IsIn(['in_transit', 'delivery_failed']) status!: 'in_transit' | 'delivery_failed';
}
