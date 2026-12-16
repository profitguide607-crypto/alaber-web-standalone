import { BadRequestException } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class SearchQuery {
  @IsOptional() @IsString() @MaxLength(120) q='';
  @IsOptional() @IsString() @MaxLength(80) category?:string;
  @IsOptional() @IsString() @MaxLength(10) from?:string;
  @IsOptional() @IsString() @MaxLength(10) to?:string;
  @IsOptional() @Type(()=>Number) @IsInt() @Min(1) @Max(100) limit=30;
  @IsOptional() @Type(()=>Number) @IsInt() @Min(0) @Max(10000) offset=0;
}
export function validateSearch(query:SearchQuery) {
  if(typeof query.q!=='string'||query.q.length>120||!Number.isInteger(query.limit)||query.limit<1||query.limit>100||
    !Number.isInteger(query.offset)||query.offset<0||query.offset>10000) throw new BadRequestException('Invalid search or pagination');
  for(const date of [query.from,query.to]) if(date!==undefined &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date))
    throw new BadRequestException('Invalid search date');
  if(query.from && query.to && query.from>query.to) throw new BadRequestException('from must not exceed to');
  if(query.category!==undefined && (typeof query.category!=='string'||query.category.length>80)) throw new BadRequestException('Invalid category');
}
export function normalize(text:string) {
  return text.toLowerCase().replace(/[٠-٩۰-۹]/g,c=>String('٠١٢٣٤٥٦٧٨٩'.includes(c)?'٠١٢٣٤٥٦٧٨٩'.indexOf(c):'۰۱۲۳۴۵۶۷۸۹'.indexOf(c)))
    .replace(/[\u064B-\u065F\u0670\u0640]/g,'').replace(/[أإآٱ]/g,'ا').replace(/ى/g,'ي').replace(/\s+/g,' ').trim();
}
// A deterministic SQL UDF registered per connection. Parameters remain bound.
export function normalizedLike(text:string) {return `%${normalize(text).replace(/[!%_]/g,'!$&')}%`;}
