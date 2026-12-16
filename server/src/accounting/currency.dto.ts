import { IsInt, IsISO8601, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class CreateExchangeRateDto {
  @IsString() @Matches(/^[A-Z]{3}$/) currency!:string;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) numerator!:number;
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) denominator!:number;
  @IsOptional() @IsISO8601() validFrom?:string;
}
export class CreateCurrencyDto {
  @IsString() @Matches(/^[A-Z]{3}$/) code!:string;
  @IsString() @MinLength(2) @MaxLength(100) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(100) nameEn!:string;
  @IsInt() @Min(0) @Max(4) minorUnit!:number;
}
export class UpdateCurrencyNamesDto {
  @IsString() @MinLength(2) @MaxLength(100) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(100) nameEn!:string;
}
export class CurrencyQuoteDto {
  @IsString() @Matches(/^[A-Z]{3}$/) fromCurrency!:string;
  @IsString() @Matches(/^[A-Z]{3}$/) toCurrency!:string;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) amountMinor!:number;
  @IsOptional() @IsISO8601() asOf?:string;
}
