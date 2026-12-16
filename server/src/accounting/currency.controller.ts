import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { CreateCurrencyDto, CreateExchangeRateDto, CurrencyQuoteDto, UpdateCurrencyNamesDto } from './currency.dto';
import { CurrencyService } from './currency.service';

@Controller('companies/:companyId/currencies')
@UseGuards(AccessTokenGuard)
export class CurrencyController {
  constructor(private readonly currency:CurrencyService){}
  @Get() available(@Req() req:{userId:string},@Param('companyId') companyId:string){return this.currency.available(req.userId,companyId);}
  @Post('quote') quote(@Req() req:{userId:string},@Param('companyId') companyId:string,@Body() body:CurrencyQuoteDto){
    return this.currency.quote(req.userId,companyId,body.fromCurrency,body.toCurrency,body.amountMinor,body.asOf);
  }
  @Post('rates')
  setRate(@Req() req:{userId:string},@Param('companyId') companyId:string,@Body() body:CreateExchangeRateDto){
    return this.currency.setRate(req.userId,companyId,{currency:body.currency,numerator:body.numerator,
      denominator:body.denominator,validFrom:body.validFrom});
  }
}

@Controller('currencies')
export class CurrencyCatalogController {
  constructor(private readonly currency:CurrencyService){}
  @Get() list(){return this.currency.currencies();}
  @Patch(':code') @UseGuards(AccessTokenGuard)
  updateNames(@Req() req:{userId:string},@Param('code') code:string,@Body() body:UpdateCurrencyNamesDto){
    return this.currency.updateCurrencyNames(req.userId,code,{nameAr:body.nameAr,nameEn:body.nameEn});
  }
  @Post() @UseGuards(AccessTokenGuard)
  create(@Req() req:{userId:string},@Body() body:CreateCurrencyDto){
    return this.currency.registerCurrency(req.userId,{code:body.code,nameAr:body.nameAr,nameEn:body.nameEn,minorUnit:body.minorUnit});
  }
}
