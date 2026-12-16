import {cartRevision} from './cart-mutation';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { ensureCompanyCustomer } from '../accounting/customer-identity';
import { SalesService } from '../accounting/sales.service';
import { CurrencyService } from '../accounting/currency.service';
import { MarketplaceOfferService } from '../marketplace/marketplace-offer.service';
import { MarketplaceCommissionService } from '../marketplace/marketplace-commission.service';
import { assertReviewedCart, checkoutFingerprint, ReviewedCheckoutItem, ReviewedCheckoutPrice } from './checkout-snapshot';
import { DeliveryCategoriesService, DeliverySelection } from '../shipping/delivery-categories.service';
import { AccountingService } from '../accounting/accounting.service';
import { TaxPolicyService } from '../accounting/tax-policy.service';
import { invoiceBases } from '../accounting/invoice-bases';

type Dependencies={store:DatabaseService;sales:SalesService;offers:MarketplaceOfferService;commissions:MarketplaceCommissionService;currency:CurrencyService;delivery:DeliveryCategoriesService;accounting:AccountingService;canShopCompany:(actor:string,company:string)=>boolean;saveCurrencyQuote:(order:string,company:string,quote:ReturnType<CurrencyService['convert']>)=>void;orderDetail:(actor:string,order:string)=>unknown};
export class CheckoutOrder {
  constructor(private readonly deps:Dependencies){}
  private get db(){return this.deps.store.database;}
  private get currency(){return this.deps.currency;}
  private get sales(){return this.deps.sales;}
  private get offers(){return this.deps.offers;}
  private get commissions(){return this.deps.commissions;}
  private canShopCompany(actor:string,company:string){return this.deps.canShopCompany(actor,company);}
  private saveCurrencyQuote(order:string,company:string,quote:ReturnType<CurrencyService['convert']>){return this.deps.saveCurrencyQuote(order,company,quote);}
  private orderDetail(actor:string,order:string){return this.deps.orderDetail(actor,order);}
  private prices(userId:string,companyId:string,warehouseId:string,functionalCurrency:string,couponCode?:string,delivery?:DeliverySelection){
      const cart=this.db.prepare('SELECT id,currency,company_id,warehouse_id FROM carts WHERE user_id=?').get(userId) as
        {id:string;currency:string;company_id:string|null;warehouse_id:string|null}|undefined;
      if(!cart) throw new BadRequestException('Cart is empty');
      if(cart.company_id!==companyId||cart.warehouse_id!==warehouseId) throw new ConflictException('Cart company or warehouse changed');
      const lines=this.db.prepare(`SELECT ci.variant_id,ci.quantity,v.sku,v.name AS variant_name,p.name_ar,p.category_id,
        COALESCE(cpr.currency,pl.currency) AS currency,COALESCE(cpr.amount_minor,pr.amount_minor) AS amount_minor
        FROM cart_items ci JOIN product_variants v ON v.id=ci.variant_id JOIN products p ON p.id=v.product_id
        LEFT JOIN companies co ON co.id=?
        LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
          AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id AND cp.variant_id=v.id
            AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        LEFT JOIN price_lists pl ON pl.is_default=1
        LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
          AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
          AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
            AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        WHERE ci.cart_id=? AND v.is_active=1 AND p.status='active' AND COALESCE(cpr.amount_minor,pr.amount_minor) IS NOT NULL ORDER BY ci.variant_id`)
        .all(companyId,cart.id) as
        {variant_id:string;quantity:number;sku:string;variant_name:string;name_ar:string;category_id:string;currency:string;amount_minor:number}[];
      const count=(this.db.prepare('SELECT count(*) AS n FROM cart_items WHERE cart_id=?').get(cart.id) as {n:number}).n;
      if(!lines.length||lines.length!==count) throw new ConflictException('Cart contains unavailable or unpriced items');
      const currency=lines[0].currency; let subtotal=0;
      for(const line of lines) {
        if(line.currency!==currency||line.currency!==functionalCurrency||cart.currency!==currency)
          throw new ConflictException('Price list currency must match the company functional currency');
        const amount=line.quantity*line.amount_minor;
        if(!Number.isSafeInteger(amount)||!Number.isSafeInteger(subtotal+amount)) throw new BadRequestException('Order total exceeds supported amount');
        subtotal+=amount;
      }

      const customer=this.db.prepare('SELECT id FROM customers WHERE company_id=? AND user_id=? AND is_active=1').get(companyId,userId) as {id:string}|undefined;
      const evaluation=this.offers.evaluateForCheckout(companyId,{currency,subtotalMinor:subtotal,customerId:customer?.id,couponCode,
        lines:lines.map(line=>({variantId:line.variant_id,quantity:line.quantity,unitPriceMinor:line.amount_minor,categoryId:line.category_id}))});
      const selected=delivery?this.deps.delivery.approved(companyId,currency,delivery):undefined;
      if(selected&&lines.some(l=>l.variant_id===selected.service_variant_id))throw new ConflictException('Delivery service must not also occur in the merchandise cart');
      const fee=selected?.fee_minor??0;
      if(!Number.isSafeInteger(subtotal+fee)||!Number.isSafeInteger(evaluation.totalMinor+fee))throw new ConflictException('Unsafe checkout total');
      const baseLines=lines.map(l=>({id:l.variant_id,variant_id:l.variant_id,line_total_minor:l.quantity*l.amount_minor}));
      if(selected)baseLines.push({id:selected.service_variant_id,variant_id:selected.service_variant_id,line_total_minor:fee});
      const bases=invoiceBases(baseLines,evaluation.totalMinor+fee,selected?.service_variant_id);
      const date=new Date().toISOString().slice(0,10);
      const tax=new TaxPolicyService(this.deps.store,this.deps.accounting).calculate(companyId,'sales',date,bases);
      if(!Number.isSafeInteger(tax.grossMinor)||tax.grossMinor<=0||!Number.isSafeInteger(tax.netMinor)||tax.netMinor<0||!Number.isSafeInteger(tax.taxMinor))throw new ConflictException('Unsafe checkout tax result');
      const quote={actorId:userId,companyId,warehouseId,cartRevision:cartRevision(this.db,userId),currency,subtotalMinor:subtotal,discountMinor:evaluation.discountMinor,
        delivery: selected?{id:selected.id,revision:selected.revision,label:selected.name_ar,feeMinor:fee,serviceVariantId:selected.service_variant_id,revenueAccountId:selected.revenue_account_id}:null,
        netMinor:tax.netMinor,taxMinor:tax.taxMinor,totalMinor:tax.grossMinor,priceMode:tax.priceMode,taxRevision:tax.revision,date,
        items:lines.map(l=>({variantId:l.variant_id,quantity:l.quantity,unitPriceMinor:l.amount_minor})),
        offers:evaluation.selected,taxes:tax.lines};
      return {lines,cart,currency,subtotal,customer,evaluation,selected,fee,tax,quote,quoteHash:createHash('sha256').update(JSON.stringify(quote)).digest('hex')};
  }
  quote(userId:string,companyId:string,warehouseId:string,delivery:DeliverySelection,couponCode?:string){
    if(!delivery)throw new BadRequestException('Delivery category required for quote');
    this.db.exec('BEGIN');
    try{
      if(!this.canShopCompany(userId,companyId))throw new ForbiddenException('Company access required');
      const company=this.db.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(companyId) as {functional_currency:string}|undefined;
      if(!company?.functional_currency||!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=? AND is_active=1').get(warehouseId,companyId))throw new NotFoundException('Company or warehouse unavailable');
      const plan=this.prices(userId,companyId,warehouseId,company.functional_currency,couponCode,delivery);
      const {offers:internalOffers,taxes:internalTaxes,delivery:selected,...publicQuote}=plan.quote;
      const publicDelivery=selected?{id:selected.id,revision:selected.revision,label:selected.label,feeMinor:selected.feeMinor}:null;
      this.db.exec('COMMIT');return {...publicQuote,delivery:publicDelivery,quoteHash:plan.quoteHash};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  checkout(userId:string,addressId:string,idempotencyKey:string,companyId:string,warehouseId:string,quoteCurrency?:string,couponCode?:string,
    reviewedPrice?:ReviewedCheckoutPrice,reviewedItems?:ReviewedCheckoutItem[],recognitionPolicy?:string,expectedCartRevision?:string,delivery?:DeliverySelection,reviewedQuoteHash?:string) {
    if(!!delivery!==!!reviewedQuoteHash)throw new BadRequestException('Delivery selection and reviewed quote hash must be supplied together');
    const targetCurrency=quoteCurrency??this.currency.baseCurrency(companyId);
    const legacyHash=createHash('sha256').update((recognitionPolicy?JSON.stringify({checkout:checkoutFingerprint({addressId,companyId,warehouseId,targetCurrency,couponCode,reviewedPrice,reviewedItems}),recognitionPolicy}):checkoutFingerprint({addressId,companyId,warehouseId,targetCurrency,couponCode,reviewedPrice,reviewedItems}))).digest('hex');
    const requestHash=expectedCartRevision?createHash('sha256').update(JSON.stringify({legacyHash,expectedCartRevision})).digest('hex'):legacyHash;
    const canonicalHash=delivery?createHash('sha256').update(JSON.stringify({requestHash,delivery,reviewedQuoteHash})).digest('hex'):requestHash;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous=this.db.prepare(`SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?`)
        .get(`order:${userId}`,idempotencyKey) as {request_hash:string;response_json:string|null}|undefined;
      if(previous) {
        if(previous.request_hash!==canonicalHash) throw new ConflictException('Idempotency key reused with different request');
        const saved=JSON.parse(previous.response_json??'{}') as {orderId:string};
        const existing=this.orderDetail(userId,saved.orderId); this.db.exec('COMMIT'); return existing;
      }
      if(!delivery||!reviewedQuoteHash)throw new ConflictException('Delivery quote required; legacy unresolved checkout requires review');
      if(!expectedCartRevision||cartRevision(this.db,userId)!==expectedCartRevision)throw new ConflictException('Cart revision changed or legacy checkout requires review');
      const address=this.db.prepare(`SELECT id,recipient,phone,country_code,city,address_line FROM customer_addresses WHERE id=? AND user_id=?`)
        .get(addressId,userId); if(!address) throw new NotFoundException('Shipping address not found');
      if(!this.canShopCompany(userId,companyId))
        throw new ForbiddenException('Company access required');
      if(!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=? AND is_active=1').get(warehouseId,companyId))
        throw new NotFoundException('Warehouse not found in company');
      const company=this.db.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(companyId) as {functional_currency:string|null}|undefined;
      if(!company?.functional_currency) throw new ConflictException('Company functional currency must be configured before sale');
      const plan=this.prices(userId,companyId,warehouseId,company.functional_currency,couponCode,delivery);
      const {lines,cart,currency,subtotal,evaluation,selected,fee}=plan;
      if(delivery&&(!reviewedQuoteHash||reviewedQuoteHash!==plan.quoteHash))throw new ConflictException('Checkout quote changed; explicit review required');
      assertReviewedCart({reviewedPrice,reviewedItems,lines,currency,subtotalMinor:subtotal,totalMinor:evaluation.totalMinor,
        discountMinor:evaluation.discountMinor,couponCode,offlineReplay:!expectedCartRevision&&!!reviewedItems});
      if(evaluation.totalMinor<=0) throw new ConflictException('A sale must retain a positive merchandise total after discounts');
      const customer=ensureCompanyCustomer(this.db,userId,companyId);
      const orderId=randomUUID(),orderNumber=`AL-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      this.db.prepare(`INSERT INTO orders(id,order_number,user_id,address_snapshot,status,currency,subtotal_minor,discount_minor,total_minor,idempotency_key,company_id,warehouse_id,customer_id)
        VALUES(?,?,?,?,'pending',?,?,?,?,?,?,?,?)`).run(orderId,orderNumber,userId,JSON.stringify(address),currency,subtotal+fee,evaluation.discountMinor,evaluation.totalMinor+fee,idempotencyKey,companyId,warehouseId,customer.id);
      for(const line of lines) this.db.prepare(`INSERT INTO order_items(id,order_id,variant_id,sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor)
        VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),orderId,line.variant_id,line.sku,`${line.name_ar} — ${line.variant_name}`,
          line.quantity,line.amount_minor,line.quantity*line.amount_minor);
      if(selected){
        const itemId=randomUUID();
        this.db.prepare('INSERT INTO order_items(id,order_id,variant_id,sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor) VALUES(?,?,?,?,?,1,?,?)')
          .run(itemId,orderId,selected.service_variant_id,selected.sku,selected.name_ar,fee,fee);
        this.db.prepare('INSERT INTO order_delivery_snapshots(order_id,company_id,method_id,order_item_id,service_variant_id,revenue_account_id,label,currency,fee_minor,method_revision,quote_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
          .run(orderId,companyId,selected.id,itemId,selected.service_variant_id,selected.revenue_account_id,selected.name_ar,currency,fee,selected.revision,reviewedQuoteHash!);
      }
      this.offers.commitForOrder(companyId,orderId,customer.id,evaluation);
      if(recognitionPolicy==='on_receipt_v1') this.db.prepare('INSERT INTO order_recognition_policies(order_id,company_id) VALUES(?,?)').run(orderId,companyId);
      const invoice=this.sales.issueOrderInvoice(orderId,userId,'store_order','credit',plan.quote.date);
      if(delivery&&(invoice.totalMinor!==plan.tax.grossMinor||invoice.subtotalMinor!==plan.tax.netMinor||invoice.taxMinor!==plan.tax.taxMinor))throw new ConflictException('Invoice differs from reviewed checkout quote');
      const commission=this.commissions.accrueForOrder(companyId,orderId,userId);
      this.db.prepare('UPDATE orders SET total_minor=? WHERE id=?').run(invoice.totalMinor,orderId);
      const quote=this.currency.convert(companyId,currency,targetCurrency,invoice.totalMinor);
      this.saveCurrencyQuote(orderId,companyId,quote);
      this.db.prepare('DELETE FROM cart_items WHERE cart_id=?').run(cart.id);
      this.db.prepare(`INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)`)
        .run(`order:${userId}`,idempotencyKey,canonicalHash,JSON.stringify({orderId}));
      this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'order.created','order',?,?)`).run(randomUUID(),userId,orderId,JSON.stringify({orderNumber,subtotalMinor:subtotal,discountMinor:evaluation.discountMinor,totalMinor:invoice.totalMinor,deliveryFeeMinor:fee,currency,invoiceId:invoice.id,commissionMinor:commission.totalMinor}));
      const result=this.orderDetail(userId,orderId); this.db.exec('COMMIT'); return result;
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
}
