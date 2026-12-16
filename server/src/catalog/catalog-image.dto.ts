import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, Matches } from 'class-validator';

export class CreateCatalogImageDto {
  @IsString() @Matches(/^(https:\/\/|data:image\/(jpeg|png|webp);base64,)[^\s]+$/) @MaxLength(12_000_000) url!: string;
  @IsOptional() @IsString() @MaxLength(240) altText?: string;
  @IsOptional() @IsString() @MaxLength(255) storageKey?: string;
  @IsOptional() @IsIn(['image/avif', 'image/webp', 'image/jpeg', 'image/png']) mimeType?: string;
  @IsOptional() @IsInt() @Min(1) @Max(25_000_000) byteSize?: number;
  @IsOptional() @IsInt() @Min(1) @Max(20_000) width?: number;
  @IsOptional() @IsInt() @Min(1) @Max(20_000) height?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) sortOrder?: number;
  @IsOptional() isPrimary?: boolean;
}

export class UpdateCatalogImageDto {
  @IsOptional() @IsString() @MaxLength(240) altText?: string;
  @IsOptional() @IsInt() @Min(0) @Max(100_000) sortOrder?: number;
  @IsOptional() isPrimary?: boolean;
}
