import { Body, Controller, Get, Put, Param, Req, UseGuards, Injectable, Header, ConflictException, NotFoundException } from '@nestjs/common';
import { IsInt, IsObject, Max, Min } from 'class-validator';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { parseStorefrontSettings } from './storefront-settings';

export class StorefrontUpdateDto {
 @IsInt() @Min(0) @Max(9007199254740990) expectedRevision!:number;
 @IsObject() settings!:Record<string,unknown>;
}
@Injectable()
export class StorefrontService {
 constructor(private readonly store:DatabaseService,private readonly authorization:AccountingService){}
 get(company:string) {
  const db=this.store.database;
  if(!db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=1').get(company)) throw new NotFoundException('company_not_found');
  const row=db.prepare('SELECT revision,settings_json FROM company_storefront_settings WHERE company_id=?').get(company) as {revision:number;settings_json:string}|undefined;
  // Public projection contains ONLY presentation; no actors, credentials or ledger data.
  return {companyId:company,revision:row?.revision??0,settings:parseStorefrontSettings(row?JSON.parse(row.settings_json):{})};
 }
 update(user:string,company:string,body:StorefrontUpdateDto) {
  this.authorization.assertCompanyPermission(user,company,'companies:manage');
  const settings=parseStorefrontSettings(body.settings), db=this.store.database;
  db.exec('BEGIN IMMEDIATE');
  try {
   this.authorization.assertCompanyPermission(user,company,'companies:manage');
   const old=this.get(company);
   if(old.revision!==body.expectedRevision)throw new ConflictException('storefront_revision_conflict');
   for(const card of settings.cards)if(card.categoryId && !db.prepare(`SELECT 1 FROM categories WHERE id=? AND is_active=1 LIMIT 1`).get(card.categoryId)) {
    throw new ConflictException('storefront_category_not_in_company_catalog');
   }
   db.prepare(`INSERT INTO company_storefront_settings(company_id,revision,settings_json,updated_by)
    VALUES(?,?,?,?) ON CONFLICT(company_id) DO UPDATE SET revision=excluded.revision,settings_json=excluded.settings_json,
    updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(company,old.revision+1,JSON.stringify(settings),user);
   this.authorization.audit(user,'storefront.updated','company_storefront',company,{beforeRevision:old.revision,revision:old.revision+1,cardCount:settings.cards.length});
   const verified=this.get(company);
   db.exec('COMMIT');return verified;
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
}
@Controller('catalog/companies/:companyId/storefront')
export class StorefrontController {
 constructor(private readonly service:StorefrontService){}
 @Get() @Header('Cache-Control','no-store') get(@Param('companyId') company:string){return this.service.get(company);}
 @Put() @UseGuards(AccessTokenGuard) @Header('Cache-Control','no-store')
 put(@Req()req:{userId:string},@Param('companyId') company:string,@Body() body:StorefrontUpdateDto){return this.service.update(req.userId,company,body);}
}
