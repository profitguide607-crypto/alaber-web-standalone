import { Equals, IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class GuestSessionDto {
  @IsString() @MaxLength(80) companyId!:string;
  @IsString() @MaxLength(80) warehouseId!:string;
}
export class GuestCartItemDto {
  @IsString() @MinLength(1) @MaxLength(80) variantId!:string;
  @IsInt() @Min(1) @Max(100) quantity!:number;
}
export class GuestAddressDto {
  @IsOptional() @IsIn(['on_receipt_v1']) recognitionPolicy?:string;
  @IsString() @MinLength(2) @MaxLength(120) recipient!:string;
  @IsString() @Matches(/^(?:\+?[0-9 ()-]{7,32}|[^\s@]+@[^\s@]+\.[^\s@]+)$/) @MaxLength(254) phone!:string;
  @IsString() @Matches(/^[A-Z]{2}$/) countryCode!:string;
  @IsString() @MinLength(2) @MaxLength(120) city!:string;
  @IsString() @MinLength(5) @MaxLength(500) addressLine!:string;
  @IsOptional() @IsString() @Matches(/^[A-Z]{3}$/) quoteCurrency?:string;
  @IsOptional() @IsString() @MaxLength(80) couponCode?:string;
}

export class GuestAccountScopeDto {
  @IsString() @MinLength(1) @MaxLength(80) companyId!:string;
  @IsString() @MinLength(1) @MaxLength(80) warehouseId!:string;
}
export class GuestAccountLinkDto extends GuestAccountScopeDto {
  @IsString() @Matches(/^[A-Za-z0-9._:-]{1,80}$/) expectedOwnerUserId!:string;
  @IsBoolean() @Equals(true) confirmed!:boolean;
  @IsString() @Matches(/^[a-f0-9]{64}$/) expectedCartRevision!:string;
  @IsString() @Matches(/^[a-f0-9]{64}$/) expectedGuestRevision!:string;
}
