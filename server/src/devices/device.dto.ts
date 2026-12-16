import { IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDeviceDto {
  @IsString() @MinLength(2) @MaxLength(80) programId!: string;
  @IsString() @MinLength(2) @MaxLength(160) deviceId!: string;
  @IsIn(['main_server', 'terminal', 'customer_web', 'employee_web']) role!: string;
  @IsOptional() @IsString() @MaxLength(160) mainDeviceId?: string;
  @IsOptional() @IsString() @MaxLength(160) companyId?: string;
}

export class DeviceHeartbeatDto {
  @IsString() @MinLength(2) @MaxLength(80) programId!: string;
  @IsString() @MinLength(2) @MaxLength(160) deviceId!: string;
  @IsOptional() @IsString() @MaxLength(40) link?: string;
}

export class CoordinatorConfigDto {
  @IsString() @MinLength(2) @MaxLength(80) programId!: string;
  @IsString() @MinLength(2) @MaxLength(160) mainDeviceId!: string;
  @IsOptional() @IsString() @MaxLength(500) cloudApiBaseUrl?: string;
  @IsOptional() @IsString() @MaxLength(20000) cloudConfigJson?: string;
}
