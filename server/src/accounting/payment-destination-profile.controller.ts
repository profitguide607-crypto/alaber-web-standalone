import { Body, ConflictException, Controller, Get, NotFoundException, Param, Patch, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import { AccountingService } from './accounting.service';
import { DatabaseService } from '../database.service';
import { PaymentDestinationProfileDto, readDestinationProfile, validateDestinationProfile } from './payment-destination-profile';

@Controller('companies/:companyId/payment-destinations/:kind/:id/profile')
@UseGuards(AccessTokenGuard)
export class PaymentDestinationProfileController {
  constructor(private readonly store:DatabaseService, private readonly accounting:AccountingService) {}
  private destination(user:string, company:string, kind:string, id:string) {
    this.accounting.assertCompanyPermission(user,company,'companies:manage');
    if (!['bank','wallet'].includes(kind)) throw new NotFoundException('Destination not found');
    const table = kind === 'bank' ? 'bank_accounts' : 'wallet_accounts';
    const row = this.store.database.prepare(`SELECT * FROM ${table} WHERE company_id=? AND id=?`).get(company,id);
    if (!row) throw new NotFoundException('Destination not found');
    return row;
  }
  @Get()
  get(@Req() req:{userId:string}, @Param('companyId') company:string, @Param('kind') kind:string, @Param('id') id:string) {
    const row = this.destination(req.userId,company,kind,id);
    return readDestinationProfile(this.store.database,company,kind,id) ?? {
      displayName:row.bank_name ?? row.provider_name, publicAccount:'',accountHolder:'',instructions:'',
      iconUrl:'',appUrl:'',storeUrl:'',showProvider:true,showAccount:false,showInstructions:true,referenceLabel:'مرجع التحويل',revision:0,
    };
  }
  @Patch()
  save(@Req() req:{userId:string}, @Param('companyId') company:string, @Param('kind') kind:string, @Param('id') id:string, @Body() input:PaymentDestinationProfileDto) {
    const data=validateDestinationProfile(input), db=this.store.database;
    db.exec('BEGIN IMMEDIATE');
    try {
      this.destination(req.userId,company,kind,id);
      const old=readDestinationProfile(db,company,kind,id);
      if ((old?.revision ?? 0)!==input.revision) throw new ConflictException('payment_profile_revision_changed');
      db.prepare(`INSERT INTO payment_destination_profiles(company_id,destination_kind,destination_id,profile_json,revision,updated_by)
        VALUES(?,?,?,?,?,?) ON CONFLICT(company_id,destination_kind,destination_id) DO UPDATE SET
        profile_json=excluded.profile_json,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
        .run(company,kind,id,JSON.stringify(data),input.revision+1,req.userId);
      // Audit records ids/revision, not published account or image data.
      this.accounting.audit(req.userId,'payment.destination_display_updated',`${kind}_account`,id,{companyId:company,revision:input.revision+1});
      db.exec('COMMIT');return {...data,revision:input.revision+1};
    } catch(error) {db.exec('ROLLBACK');throw error;}
  }
}
