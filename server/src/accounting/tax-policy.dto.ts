import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
export type TaxType='vat'|'gst'|'sales'|'withholding'|'income'|'corporate'|'excise'|'customs';
export type TaxTreatment='standard'|'zero_rated'|'exempt'|'out_of_scope'|'reverse_charge';
export type TaxScope='sales'|'purchases'|'imports'|'payments'|'income'|'all';
export class UpdateTaxSettingsDto {
 @IsInt() @Min(1) expectedRevision!:number;
 @IsOptional() @IsBoolean() enabled?:boolean;
 @IsOptional() @IsIn(['none','summary','line']) displayMode?:'none'|'summary'|'line';
 @IsOptional() @IsIn(['exclusive','inclusive']) priceMode?:'exclusive'|'inclusive';
 @IsOptional() @IsIn(['half_up']) roundingMode?:'half_up';
 @IsOptional() @IsIn(['line']) roundingScope?:'line';
 @IsOptional() @IsObject() documentScope?:Record<string,boolean>;
 @IsOptional() @IsArray() @ArrayMaxSize(8) @IsIn(['vat','gst','sales','withholding','income','corporate','excise','customs'],{each:true}) taxTypes?:TaxType[];
 @IsOptional() @IsArray() @ArrayMaxSize(5) @IsIn(['standard','zero_rated','exempt','out_of_scope','reverse_charge'],{each:true}) taxTreatments?:TaxTreatment[];
 @IsOptional() @IsString() @MaxLength(100) jurisdictionCode?:string;
 @IsOptional() @IsObject() accountMapping?:Record<string,string>;
 @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom!:string;
}
export class CreateTaxRuleDto {
 @IsString() @Matches(/^[A-Z][A-Z0-9_.-]{1,40}$/) code!:string;
 @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
 @IsString() @MinLength(2) @MaxLength(120) nameEn!:string;
 @IsIn(['vat','gst','sales']) taxType!:TaxType;
 @IsIn(['standard','zero_rated','exempt','out_of_scope']) treatment!:TaxTreatment;
 @IsIn(['sales']) scope!:TaxScope;
 @IsOptional() @IsInt() @Min(0) @Max(10000) rateBps?:number;
 @IsIn(['net']) base!:'net'|'gross'|'custom';
 @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveFrom!:string;
 @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) effectiveTo?:string;
 @IsOptional() @IsString() @MaxLength(100) outputAccountId?:string;
 @IsOptional() @IsString() @MaxLength(100) inputAccountId?:string;
 @IsOptional() @IsString() @MaxLength(100) payableAccountId?:string;
 @IsOptional() @IsString() @MaxLength(500) sourceReference?:string;
 @IsOptional() @IsIn(['draft']) approvalStatus?:'draft'|'approved'|'retired';
}
export class ApproveSalesTaxDto {
 @IsString() @MinLength(5) @MaxLength(500) reason!:string;
}
