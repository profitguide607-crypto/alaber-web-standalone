import { Body, Controller, Get, Headers, Param, Put, Query, Req, UseGuards, BadRequestException } from '@nestjs/common';
import { IsBoolean, IsInt, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { DeliveryCategoriesService } from './delivery-categories.service';
export class SaveDeliveryCategoryDto {
  @IsString() @MinLength(1) @MaxLength(120) nameAr!:string;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) feeMinor!:number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!:string;
  @IsString() @MinLength(1) @MaxLength(80) serviceVariantId!:string;
  @IsString() @MinLength(1) @MaxLength(160) revenueAccountId!:string;
  @IsBoolean() active!:boolean;
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) expectedRevision!:number;
}
@Controller('companies/:companyId/delivery-categories')
@UseGuards(AccessTokenGuard)
export class DeliveryCategoriesController {
  constructor(private readonly categories:DeliveryCategoriesService){}
  @Get() list(@Req() req:{userId:string},@Param('companyId') company:string,@Query('admin') admin?:string){return this.categories.list(req.userId,company,admin==='true');}
  @Get('options') options(@Req() req:{userId:string},@Param('companyId') company:string){return this.categories.options(req.userId,company);}
  @Put(':id') save(@Req() req:{userId:string},@Param('companyId') company:string,@Param('id') id:string,@Headers('idempotency-key') key:string,@Body() body:SaveDeliveryCategoryDto){
    if(!key)throw new BadRequestException('Idempotency-Key required');return this.categories.save(req.userId,company,id,key,body);
  }
}
