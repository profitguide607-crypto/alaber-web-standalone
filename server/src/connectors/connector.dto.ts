import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class ConnectorSyncDto {
  @IsString() operation!: string;
  @IsString() idempotencyKey!: string;
  @IsOptional() @IsString() payloadJson?: string;
  @IsOptional() @IsInt() @Min(1) @Max(5) attempts?: number;
}
