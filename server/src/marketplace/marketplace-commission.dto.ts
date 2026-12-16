import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CreateCommissionRuleDto {
  @IsOptional() @IsString() sourceId?: string;
  @IsOptional() @IsString() partnerId?: string;
  @IsIn(['subscription', 'listing', 'sale', 'referral', 'payment', 'fulfillment', 'storage', 'return', 'liquidation', 'advertising', 'other']) commissionType!: string;
  @IsIn(['gross_order', 'net_order', 'line', 'unit', 'fixed']) basis!: string;
  @IsOptional() @IsInt() @Min(0) @Max(10000) rateBps?: number;
  @IsOptional() @IsInt() @Min(0) fixedAmountMinor?: number;
  @IsOptional() @IsInt() @Min(0) minimumAmountMinor?: number;
  @IsString() currency!: string;
  @IsOptional() eligibility?: Record<string, unknown>;
  @IsString() validFrom!: string;
  @IsOptional() @IsString() validUntil?: string;
}

export class CommissionQueryDto {
  @IsOptional() @IsIn(['draft', 'pending_approval', 'active', 'expired', 'cancelled']) status?: string;
  @IsOptional() @IsString() partnerId?: string;
}

export class CommissionSimulationDto {
  @IsString() orderId!: string;
}
