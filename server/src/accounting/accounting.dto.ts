import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class CurrencyDto { @IsString() @Matches(/^[A-Z]{3}$/) currency!:string; }
export class JournalLineDto {
  @IsString() @MinLength(1) @MaxLength(100) accountId!:string;
  @IsOptional() @IsString() @MaxLength(80) costCenterId?:string;
  @IsOptional() @IsInt() @Min(0) debitMinor?:number;
  @IsOptional() @IsInt() @Min(0) creditMinor?:number;
  @IsOptional() @IsString() @MaxLength(300) description?:string;
}
export class JournalDto {
  @IsString() @Matches(/^[A-Z]{3}$/) currency!:string;
  @IsString() @MinLength(3) @MaxLength(500) description!:string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}(T.*)?$/) occurredAt?:string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(200) @ValidateNested({each:true}) @Type(()=>JournalLineDto) lines!:JournalLineDto[];
}
export class CreateAccountDto {
  @IsString() @MinLength(2) @MaxLength(120) nameAr!: string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!: string;
  @IsIn(['asset','liability','equity','revenue','expense']) accountType!: 'asset'|'liability'|'equity'|'revenue'|'expense';
  @IsIn(['debit','credit']) normalBalance!: 'debit'|'credit';
  @IsString() @MinLength(1) @MaxLength(80) parentAccountId!: string;
  @IsBoolean() isPosting!: boolean;
  @IsOptional() @IsIn(['single','multi']) currencyMode?: 'single'|'multi';
}
export class AccountChartQueryDto {
  @IsOptional() @IsString() @MaxLength(120) q?: string;
  @IsOptional() @IsString() @MaxLength(80) parentAccountId?: string;
  @IsOptional() @IsString() @Matches(/^(true|false|1|0)$/) includeInactive?: string;
}
export class UpdateAccountDto {
  @IsString() @MinLength(2) @MaxLength(120) nameAr!: string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!: string;
  @IsIn(['debit','credit']) normalBalance!: 'debit'|'credit';
}
export class AccountStatusDto { @IsBoolean() isActive!: boolean; }
export class CompanyProfileDto {
  @IsString() @MinLength(2) @MaxLength(160) nameAr!: string;
  @IsString() @MinLength(2) @MaxLength(160) nameEn!: string;
  @IsOptional() @IsString() @MaxLength(500) logoUrl?: string;
  @IsOptional() @IsString() @MaxLength(240) addressLine?: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  @IsOptional() @Matches(/^[A-Za-z]{2}$/) countryCode?: string;
}
export class ReversalDto { @IsString() @MinLength(5) @MaxLength(500) reason!:string; }
export class DateRangeDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) from!:string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) to!:string;
}
export class CreditApplicationDto {
  @IsInt() @Min(1) @Max(1000000000000) requestedLimitMinor!:number;
  @IsString() @MinLength(2) @MaxLength(160) businessName!:string;
  @IsOptional() @IsString() @MaxLength(120) registrationRef?:string;
}
export class CreditDecisionDto {
  @IsIn(['approved','rejected']) decision!:'approved'|'rejected';
  @IsOptional() @IsInt() @Min(1) @Max(1000000000000) limitMinor?:number;
  @IsOptional() @IsInt() @Min(1) @Max(365) termsDays?:number;
}
export class PaymentReceiptDto {
  @IsString() @MinLength(1) @MaxLength(80) invoiceId!:string;
  @IsInt() @Min(1) @Max(1000000000000) amountMinor!:number;
  @IsOptional() @IsString() @Matches(/^[A-Z]{3}$/) currency?:string;
  @IsIn(['cash','bank_transfer','card','online','other']) method!:string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) bankAccountId?:string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(80) walletAccountId?:string;
}
export class CreateBankAccountDto {
  @IsString() @Matches(/^[0-9A-Z_-]{2,20}$/) code!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!:string;
  @IsString() @MinLength(2) @MaxLength(120) bankName!:string;
  @IsString() @Matches(/^\d{4}$/) accountLast4!:string;
}
export class BankAccountStatusDto { @IsBoolean() isActive!:boolean; }
export class CreateWalletAccountDto {
  @IsString() @Matches(/^[0-9A-Z_-]{2,20}$/) code!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!:string;
  @IsString() @MinLength(2) @MaxLength(120) providerName!:string;
  @IsString() @Matches(/^[0-9A-Z]{4,8}$/) accountLast4!:string;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!:string;
}
export class StockLineDto {
  @IsString() @MinLength(1) @MaxLength(80) variantId!:string;
  @IsInt() @Min(1) @Max(100000) quantity!:number;
  @IsOptional() @IsInt() @Min(1) @Max(1000000000000) unitCostMinor?:number;
}
export class StockReceiptDto {
  @IsIn(['opening','purchase']) type!:'opening'|'purchase';
  @IsString() @MinLength(3) @MaxLength(200) reference!:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({each:true}) @Type(()=>StockLineDto) lines!:StockLineDto[];
}
export class StockAdjustmentDto {
  @IsIn(['increase','decrease']) direction!:'increase'|'decrease';
  @IsString() @MinLength(3) @MaxLength(200) reference!:string;
  @IsInt() @Min(1) @Max(100000) quantity!:number;
  @IsOptional() @IsInt() @Min(1) @Max(1000000000000) unitCostMinor?:number;
}
export class ClosePeriodDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) startsOn!:string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) endsOn!:string;
}
export class RoleAssignmentDto { @IsString() @MaxLength(80) roleCode!:string; }
export class CompanyMembershipDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsEmail() @MaxLength(254) email!:string;
}
export class CreateWarehouseDto {
  @IsString() @Matches(/^[A-Z0-9_-]{2,20}$/) code!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!:string;
  @IsOptional() @IsIn([true,false]) storefrontEnabled?:boolean;
}
export class ReturnLineDto {
  @IsString() @MinLength(1) @MaxLength(80) invoiceLineId!:string;
  @IsInt() @Min(1) @Max(100000) quantity!:number;
}
export class SalesReturnDto {
  @IsString() @MinLength(5) @MaxLength(500) reason!:string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>ReturnLineDto) lines!:ReturnLineDto[];
}
export class ManualSalesLineDto {
  @IsString() @MinLength(1) @MaxLength(80) variantId!:string;
  @IsInt() @Min(1) @Max(100000) quantity!:number;
  @IsInt() @Min(0) @Max(1000000000000) unitPriceMinor!:number;
}
export class ManualSalesInvoiceDto {
  @IsString() @MinLength(1) @MaxLength(80) warehouseId!:string;
  @IsString() @MinLength(1) @MaxLength(80) customerId!:string;
  @IsIn(['cash','credit']) paymentMethod!: 'cash'|'credit';
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({each:true}) @Type(()=>ManualSalesLineDto) lines!:ManualSalesLineDto[];
}
