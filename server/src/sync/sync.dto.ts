import { ArrayMaxSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

export class SyncOperationDto {
  @IsString() @MinLength(1) @MaxLength(160) operationId!: string;
  @IsString() @MinLength(1) @MaxLength(120) entityType!: string;
  @IsString() @MinLength(1) @MaxLength(160) entityId!: string;
  @IsString() @MinLength(1) @MaxLength(40) operation!: string;
  @IsObject() payload!: Record<string, unknown>;
  @IsString() @MinLength(1) @MaxLength(128) requestHash!: string;
  @IsOptional() @IsInt() @Min(0) version?: number;
}

export class SyncPushDto {
  @IsString() @MinLength(1) @MaxLength(160) deviceId!: string;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => SyncOperationDto)
  operations!: SyncOperationDto[];
}

export class SyncPullQueryDto {
  @IsOptional() @IsString() @MaxLength(160) cursor?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(160) deviceId?: string;
  @IsOptional() @IsInt() @Min(1) @Max(500) limit?: number;
}

export class SyncResolveDto {
  @IsOptional() @IsString() @MinLength(1) @MaxLength(160) deviceId?: string;
  @IsString() @MinLength(1) @MaxLength(200) conflictId!: string;
  @IsIn(['local', 'remote']) resolution!: 'local' | 'remote';
}
