import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export const CATALOG_PRODUCT_SORTS = ['newest', 'price_asc', 'price_desc', 'name'] as const;

export class CatalogScopeDto {
  @IsOptional() @IsString() @MaxLength(80) companyId?:string;
  @IsOptional() @IsString() @MaxLength(80) warehouseId?:string;
}
export class CatalogQueryDto extends CatalogScopeDto {
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsString() @MaxLength(80) category?: string;
  @IsOptional() @IsString() @MaxLength(80) brand?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) minPrice?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) maxPrice?: number;
  @IsOptional() @IsIn(CATALOG_PRODUCT_SORTS) sort: typeof CATALOG_PRODUCT_SORTS[number] = 'newest';
  @IsOptional() @Transform(({ value }) => value === 'true' ? true : value === 'false' ? false : value) @IsBoolean() inStockOnly?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 30;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset = 0;
}
