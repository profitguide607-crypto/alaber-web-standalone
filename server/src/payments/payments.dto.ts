import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, MaxLength, Max, Min, MinLength } from 'class-validator';

const trimString = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value;

export class RetentionDto {
  @IsInt() @Min(1) retentionDays!: number;
}
export class CreatePaymentMethodDto {
  @IsIn(['bank_transfer','wallet_transfer']) transferType!: 'bank_transfer'|'wallet_transfer';
  @Transform(trimString) @IsString() @MinLength(2) @MaxLength(120) publicLabel!: string;
  @Transform(trimString) @IsString() @MinLength(2) @MaxLength(1000) publicInstructions!: string;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) bankAccountId?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) walletAccountId?: string;
}
export class PaymentMethodStatusDto { @IsBoolean() isActive!: boolean; }
export class SubmitPaymentProofDto {
  @IsString() @MinLength(1) @MaxLength(80) invoiceId!: string;
  @IsString() @MinLength(1) @MaxLength(80) methodId!: string;
  @Transform(trimString) @IsString() @MinLength(2) @MaxLength(160) reference!: string;
}
export class ReviewPaymentProofDto {
  @IsIn(['accepted','rejected']) decision!: 'accepted'|'rejected';
  @IsOptional() @IsBoolean() verifiedReceived?: boolean;
  @IsOptional() @Transform(trimString) @IsString() @MinLength(3) @MaxLength(160) receivedReference?: string;
  @IsOptional() @Transform(trimString) @IsString() @MinLength(2) @MaxLength(500) reason?: string;
}
export class PaymentProofQueryDto {
  @IsOptional() @IsIn(['pending','accepted','rejected']) status?: 'pending'|'accepted'|'rejected';
}
export class CustomerPaymentProofQueryDto {
  @IsString() @MinLength(1) @MaxLength(80) invoiceId!: string;
}
export class CreatePaymentIntentDto {
  @IsString() @MinLength(1) @MaxLength(80) invoiceId!: string;
  @IsString() @MinLength(1) @MaxLength(80) methodId!: string;
}
export class CreatePaymentAttemptDto {
  @IsString() @MinLength(1) @MaxLength(200) packageName!: string;
}
export class PaymentIntentWebhookDto {
  @IsString() @MinLength(1) @MaxLength(160) eventId!: string;
  @IsString() @MinLength(1) @MaxLength(80) intentId!: string;
  @IsIn(['pending_provider','succeeded','failed']) status!: 'pending_provider'|'succeeded'|'failed';
  @IsOptional() @IsString() @MaxLength(160) externalReference?: string;
  @IsOptional() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) amountMinor?: number;
  @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
}
