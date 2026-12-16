import { IsBoolean, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class RegisterDto {
  @IsOptional() @IsBoolean() allowDuplicateContact?:boolean;
  @IsOptional() @IsEmail() @MaxLength(254) email?: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
  @IsString() @MinLength(2) @MaxLength(120) displayName!: string;
  @IsString() @MinLength(12) @MaxLength(256) password!: string;
}

export class LoginDto {
  @IsString() @MinLength(1) @MaxLength(254) identifier!: string;
  @IsString() @MinLength(1) @MaxLength(256) password!: string;
}

export class RefreshDto {
  @IsString() @MinLength(40) @MaxLength(200) refreshToken!: string;
}

export class ChangePasswordDto {
  @IsString() @MinLength(1) @MaxLength(256) currentPassword!: string;
  @IsString() @MinLength(12) @MaxLength(256) newPassword!: string;
}
