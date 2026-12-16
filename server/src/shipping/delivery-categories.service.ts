import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { recordedCommand } from '../commerce/command-decision';

export type DeliverySelection={id:string;revision:number};
export type DeliveryCategoryInput={nameAr:string;feeMinor:number;currency:string;serviceVariantId:string;revenueAccountId:string;active:boolean;expectedRevision:number};
export type ApprovedDelivery={id:string;company_id:string;name_ar:string;fee_minor:number;currency:string;service_variant_id:string;revenue_account_id:string;revision:number;is_active:number;sku:string;variant_name:string};
@Injectable()
export class DeliveryCategoriesService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
  private get db(){return this.store.database;}
  list(actor:string,company:string,admin=false){
    this.accounting.assertCompanyPermission(actor,company,admin?'companies:manage':'catalog:read');
    return this.db.prepare(`SELECT id,company_id,name AS name_ar,fee_minor,currency,active AS is_active,
      ${admin?'service_variant_id,revenue_account_id,':''}revision FROM x7_delivery_methods
      WHERE company_id=? AND kind='flat' AND currency IS NOT NULL AND service_variant_id IS NOT NULL
        AND revenue_account_id IS NOT NULL ${admin?'':"AND active=1 AND EXISTS(SELECT 1 FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=x7_delivery_methods.service_variant_id AND v.is_active=1 AND v.item_kind='service' AND p.status='active') AND EXISTS(SELECT 1 FROM accounts a WHERE a.id=x7_delivery_methods.revenue_account_id AND a.company_id=x7_delivery_methods.company_id AND a.is_active=1 AND a.is_posting=1 AND a.account_type='revenue')"} ORDER BY name,id`).all(company);
  }
  options(actor:string,company:string){
    this.accounting.assertCompanyPermission(actor,company,'companies:manage');
    return {variants:this.db.prepare(`SELECT v.id,v.sku,v.name FROM product_variants v JOIN products p ON p.id=v.product_id
      WHERE v.item_kind='service' AND v.is_active=1 AND p.status='active' ORDER BY v.sku`).all(),
      accounts:this.db.prepare("SELECT id,code,name_ar FROM accounts WHERE company_id=? AND account_type='revenue' AND is_posting=1 AND is_active=1 ORDER BY code").all(company),
      currencies:this.db.prepare('SELECT code,minor_unit FROM currencies WHERE is_active=1 ORDER BY code').all()};
  }
  save(actor:string,company:string,id:string,key:string,input:DeliveryCategoryInput){
    this.accounting.assertCompanyPermission(actor,company,'companies:manage');
    if(!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(id)||!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key)||
      typeof input.nameAr!=='string'||input.nameAr.trim().length<1||input.nameAr.length>120||typeof input.active!=='boolean'||
      !Number.isSafeInteger(input.feeMinor)||input.feeMinor<0||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0||
      !/^[A-Z]{3}$/.test(input.currency))throw new BadRequestException('Invalid delivery category');
    const normalized={id,company,nameAr:input.nameAr.trim(),feeMinor:input.feeMinor,currency:input.currency,serviceVariantId:input.serviceVariantId,revenueAccountId:input.revenueAccountId,active:input.active,expectedRevision:input.expectedRevision};
    const hash=createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
    return recordedCommand(this.db,{company,actor,family:'shipping',resource:id,action:'save',key,legacyScope:`delivery-category:${company}:${actor}`},input,()=>{
      const scope=`delivery-category:${company}:${actor}`;
      const prior=this.db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?').get(scope,key) as {request_hash:string;response_json:string}|undefined;
      if(prior){if(prior.request_hash!==hash)throw new ConflictException('Category key reused with different content');return JSON.parse(prior.response_json);}
      const old=this.db.prepare('SELECT company_id,revision,kind FROM x7_delivery_methods WHERE id=?').get(id) as {company_id:string;revision:number;kind:string}|undefined;
      if(old&&(old.company_id!==company||old.kind!=='flat'))throw new NotFoundException('Category not found');
      if((old?.revision??0)!==input.expectedRevision)throw new ConflictException('Delivery category changed; reload and review');
      if(!this.db.prepare('SELECT 1 FROM currencies WHERE code=? AND is_active=1').get(input.currency))throw new ConflictException('Active registered currency required');
      this.validateLinks(company,input.serviceVariantId,input.revenueAccountId);
      const revision=(old?.revision??0)+1;
      if(old)this.db.prepare('UPDATE x7_delivery_methods SET name=?,fee_minor=?,currency=?,service_variant_id=?,revenue_account_id=?,active=?,revision=? WHERE id=? AND company_id=?')
        .run(input.nameAr.trim(),input.feeMinor,input.currency,input.serviceVariantId,input.revenueAccountId,input.active?1:0,revision,id,company);
      else this.db.prepare(`INSERT INTO x7_delivery_methods(id,company_id,name,kind,fee_minor,currency,service_variant_id,revenue_account_id,active,revision,min_days,max_days,created_at_ms)
        VALUES(?,?,?,'flat',?,?,?,?,?,?,0,0,?)`).run(id,company,input.nameAr.trim(),input.feeMinor,input.currency,input.serviceVariantId,input.revenueAccountId,input.active?1:0,revision,Date.now());
      const result={id,company_id:company,name_ar:input.nameAr.trim(),fee_minor:input.feeMinor,currency:input.currency,service_variant_id:input.serviceVariantId,revenue_account_id:input.revenueAccountId,is_active:input.active?1:0,revision,source:'server_shipping_management'};
      this.accounting.audit(actor,'delivery.category_saved','delivery_category',id,{companyId:company,revision});
      this.db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(scope,key,hash,JSON.stringify(result));
      return result;
    });
  }
  approved(company:string,currency:string,selected:DeliverySelection):ApprovedDelivery {
    if(!selected||typeof selected.id!=='string'||!Number.isSafeInteger(selected.revision)||selected.revision<1)throw new BadRequestException('Reviewed delivery category required');
    const row=this.db.prepare(`SELECT d.id,d.company_id,d.name AS name_ar,d.fee_minor,d.currency,d.service_variant_id,d.revenue_account_id,d.revision,d.active AS is_active,v.sku,v.name AS variant_name
      FROM x7_delivery_methods d JOIN product_variants v ON v.id=d.service_variant_id JOIN products p ON p.id=v.product_id
      WHERE d.id=? AND d.company_id=? AND d.kind='flat' AND d.active=1 AND v.item_kind='service' AND v.is_active=1 AND p.status='active'`).get(selected.id,company) as ApprovedDelivery|undefined;
    if(!row||row.currency!==currency||row.revision!==selected.revision)throw new ConflictException('Delivery category changed; review checkout');
    if(!Number.isSafeInteger(row.fee_minor)||row.fee_minor<0)throw new ConflictException('Delivery fee is invalid');
    this.validateLinks(company,row.service_variant_id,row.revenue_account_id);
    return row;
  }
  private validateLinks(company:string,variant:string,account:string){
    if(!this.db.prepare("SELECT 1 FROM product_variants v JOIN products p ON p.id=v.product_id WHERE v.id=? AND v.item_kind='service' AND v.is_active=1 AND p.status='active'").get(variant))throw new ConflictException('Select an existing active service variant; no synthetic product is created');
    if(!this.db.prepare("SELECT 1 FROM accounts WHERE id=? AND company_id=? AND account_type='revenue' AND is_posting=1 AND is_active=1").get(account,company))throw new ConflictException('Select a configured company shipping revenue account');
  }
}
