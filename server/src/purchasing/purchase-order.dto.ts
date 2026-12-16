import { IsArray, IsInt, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';

export class PurchaseOrderLineDto {
  @IsString() @MinLength(1) variantId!: string;
  @IsOptional() @IsString() listingId?: string;
  @IsInt() @Min(1) quantity!: number;
  @IsInt() @Min(0) unitCostMinor!: number;
  @IsOptional() @IsString() lotPolicy?: string;
}

export class CreatePurchaseOrderDto {
  @IsString() supplierPartnerId!: string;
  @IsString() currency!: string;
  @IsString() idempotencyKey!: string;
  @IsArray() lines!: PurchaseOrderLineDto[];
}

export class ReceivePurchaseOrderDto {
  @IsString() warehouseId!: string;
  @IsString() reference!: string;
  @IsString() idempotencyKey!: string;
  @IsArray() lines!: Array<{ variantId: string; quantity: number; unitCostMinor: number; lotNumber?: string; expiresAt?: string }>;
}

export class ReturnPurchaseOrderDto {
  @IsString() warehouseId!: string;
  @IsString() reference!: string;
  @IsString() idempotencyKey!: string;
  @IsArray() lines!: Array<{ variantId: string; quantity: number }>;
}

export class SupplierPaymentDto {
  @IsString() reference!: string;
  @IsString() paymentAccountId!: string;
  @IsInt() @Min(1) amountMinor!: number;
  @IsString() idempotencyKey!: string;
}

export class PurchaseOrderQueryDto {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @IsInt() @Min(1) limit?: number;
}

export class SupplierStatementQueryDto {
  @IsString() from!: string;
  @IsString() to!: string;
  @IsOptional() @IsString() currency?: string;
}
