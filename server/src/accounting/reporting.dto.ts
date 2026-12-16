import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

export class CreateCostCenterDto {
  @IsString() @Matches(/^[A-Z0-9_-]{2,32}$/) code!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameAr!:string;
  @IsString() @MinLength(2) @MaxLength(120) nameEn!:string;
  @IsIn(['branch','department','project','other']) centerType!:'branch'|'department'|'project'|'other';
  @IsOptional() @IsString() @MaxLength(80) parentId?:string;
}
export class AssignWarehouseCostCenterDto {
  @ValidateIf((_, value) => value !== null) @IsString() @MaxLength(80) costCenterId!:string|null;
}
export class ReportRangeDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) from!:string;
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) to!:string;
  @IsString() @Matches(/^[A-Z]{3}$/) reportCurrency!:string;
  @IsOptional() @IsString() @MaxLength(80) costCenterId?:string;
  @IsOptional() @IsString() @MaxLength(80) customerId?:string;
}
export class ConsolidatedRangeDto extends ReportRangeDto {
  @IsString() @MaxLength(2000) @Matches(/^[A-Za-z0-9:_-]+(?:,[A-Za-z0-9:_-]+){0,19}$/) companies!:string;
}
export class BalanceSheetReportDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) asOf!:string;
  @IsString() @Matches(/^[A-Z]{3}$/) reportCurrency!:string;
  @IsString() @MaxLength(2000) @Matches(/^[A-Za-z0-9:_-]+(?:,[A-Za-z0-9:_-]+){0,19}$/) companies!:string;
  @IsOptional() @IsString() @MaxLength(80) costCenterId?:string;
  @IsOptional() @IsString() @MaxLength(80) customerId?:string;
}
export class CompanyBalanceSheetDto {
  @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) asOf!:string;
  @IsString() @Matches(/^[A-Z]{3}$/) reportCurrency!:string;
  @IsOptional() @IsString() @MaxLength(80) customerId?:string;
}
