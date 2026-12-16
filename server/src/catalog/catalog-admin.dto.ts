import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class BundleComponentDto {
  @IsString() @MinLength(1) @MaxLength(80) componentVariantId!:string;
  @IsInt() @Min(1) @Max(100000) quantity!:number;
}
export class VariantCompositionDto {
  @IsIn(['stock','service','bundle']) itemKind!: 'stock'|'service'|'bundle';
  @IsArray() @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>BundleComponentDto) components!:BundleComponentDto[];
}
export class CreateCategoryDto {
  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(80) slug!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
  @IsOptional() @IsString() @MaxLength(120) nameEn?:string;
  @IsOptional() @IsInt() @Min(0) @Max(100000) sortOrder?:number;
}
export class CreateVariantDto {
  @IsString() @Matches(/^[A-Za-z0-9._-]{1,80}$/) sku!:string;
  @IsString() @MinLength(1) @MaxLength(120) name!:string;
  @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) priceMinor?:number;
  @IsOptional() @IsIn(['stock','service','bundle']) itemKind?:'stock'|'service'|'bundle';
  @IsOptional() @IsString() @MaxLength(80) barcode?:string;
  @IsOptional() @IsString() @MaxLength(240) qrCode?:string;
  @IsOptional() @IsDateString() manufactureDate?:string;
  @IsOptional() @IsDateString() expiryDate?:string;
}
export class CreateProductDto {
  @IsString() @MaxLength(80) categoryId!:string;
  @IsString() @Matches(/^[A-Za-z0-9._-]{1,80}$/) sku!:string;
  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(120) slug!:string;
  @IsString() @MinLength(2) @MaxLength(160) nameAr!:string;
  @IsOptional() @IsString() @MaxLength(160) nameEn?:string;
  @IsOptional() @IsString() @MaxLength(4000) descriptionAr?:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>CreateVariantDto) variants!:CreateVariantDto[];
}
export class UpdateProductDto {
  @IsOptional() @IsString() @MaxLength(80) categoryId?:string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9._-]{1,80}$/) sku?:string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) @MaxLength(120) slug?:string;
  @IsOptional() @IsString() @MinLength(2) @MaxLength(160) nameAr?:string;
  @IsOptional() @IsString() @MaxLength(160) nameEn?:string|null;
  @IsOptional() @IsString() @MaxLength(4000) descriptionAr?:string;
}
export class SetPriceDto {
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) amountMinor!:number;
}
