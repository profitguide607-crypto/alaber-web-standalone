import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, Matches } from 'class-validator';

export class CreateCatalogUploadDto {
  @IsString() @Matches(/^[A-Za-z0-9._-]{1,160}$/) fileName!: string;
  @IsIn(['image/webp', 'image/jpeg', 'image/png']) mimeType!: string;
  @IsInt() @Min(16) @Max(4_194_304) byteSize!: number;
  @IsOptional() @IsInt() @Min(1) @Max(20_000) width?: number;
  @IsOptional() @IsInt() @Min(1) @Max(20_000) height?: number;
  @IsOptional() @IsString() @MaxLength(240) altText?: string;
}
