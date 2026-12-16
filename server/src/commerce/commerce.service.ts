import { activeUnlinkedGuest, LINKED_ACCOUNT_ORDERS_SQL, linkGuestAccount, previewGuestAccountLink } from './guest-account-link';
import type { GuestAccountLinkDto, GuestAccountScopeDto } from './guest.dto';
import { customerReturnProjection } from './customer-return-projection';
import { publicInvoiceDelivery } from '../accounting/delivery-invoice';
import { CheckoutOrder } from './checkout-order';
import { DeliveryCategoriesService, DeliverySelection } from '../shipping/delivery-categories.service';
import { AccountingService } from '../accounting/accounting.service';
import { inspectOperationReceipt } from './operation-receipt';
import {CartCommand,cartRevision,mutateCart,readCartSnapshot} from './cart-mutation';
import { AddressCommand, mutateAddress, publicAddress } from './address-mutation';
import { receiptPolicy } from '../accounting/receipt-accounting';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { ensureCompanyCustomer } from '../accounting/customer-identity';
import { SalesService } from '../accounting/sales.service';
import { CurrencyService } from '../accounting/currency.service';
import { MarketplaceOfferService } from '../marketplace/marketplace-offer.service';
import { MarketplaceCommissionService } from '../marketplace/marketplace-commission.service';
import { assertReviewedCart, checkoutFingerprint, ReviewedCheckoutItem, ReviewedCheckoutPrice } from './checkout-snapshot';
import { createOrderStatusIdempotency } from './order-status-idempotency';
@Injectable()
export class CommerceService {
  private readonly currency:CurrencyService;
  constructor(private readonly store:DatabaseService,private readonly sales:SalesService,private readonly offers:MarketplaceOfferService,private readonly commissions:MarketplaceCommissionService,private readonly delivery:DeliveryCategoriesService,private readonly accounting:AccountingService,@Optional() currency?:CurrencyService){
    this.currency=currency??new CurrencyService(store);
  }
  private get db(){return this.store.database;}
  operationReceipt(actor:string,kind:string,key:string){return inspectOperationReceipt(this.db,actor,kind,key);}
  addAddress(userId:string,input:Record<string,unknown>,key?:string,command?:AddressCommand) {
    if(!command) throw new BadRequestException('address-outbox-v1 upgrade required');
    return mutateAddress(this.db,userId,key??'',{...command,action:'create',fields:input});
  }
  addresses(userId:string) {
    return this.db.prepare('SELECT * FROM customer_addresses WHERE user_id=? ORDER BY is_default DESC,created_at DESC').all(userId).map(publicAddress);
  }
  updateAddress(userId:string,addressId:string,input:Record<string,unknown>,key?:string,command?:AddressCommand) {
    if(!command||command.id!==addressId) throw new BadRequestException('address-outbox-v1 upgrade required');
    return mutateAddress(this.db,userId,key??'',{...command,action:'update',fields:input});
  }
  deleteAddress(userId:string,addressId:string,key?:string,command?:AddressCommand) {
    if(!command||command.id!==addressId) throw new BadRequestException('address-outbox-v1 upgrade required');
    return mutateAddress(this.db,userId,key??'',{...command,action:'delete',fields:undefined});
  }
  cartSnapshot(userId:string){return readCartSnapshot(this.db,userId,()=>this.cart(userId));}
  mutateCart(userId:string,key:string,c:CartCommand){return mutateCart(this.db,userId,key,c,()=>{if(c.action==='set')return this.setCartItem(userId,c.variantId,c.quantity,c.companyId,c.warehouseId);this.removeCartItem(userId,c.variantId);return this.cart(userId);});}
  cart(userId:string) {
    return this.db.prepare(`SELECT ci.variant_id,ci.quantity,p.name_ar AS product_name,v.name AS variant_name,v.item_kind,
      v.sku,COALESCE(cpr.amount_minor,pr.amount_minor) AS unit_price_minor,COALESCE(cpr.currency,pl.currency) AS currency,c.company_id,c.warehouse_id,
      CASE WHEN v.item_kind='service' THEN 100
        WHEN v.item_kind='bundle' THEN COALESCE((SELECT min(MAX(0,COALESCE(b.on_hand-b.reserved,0))/bc.quantity)
          FROM bundle_components bc LEFT JOIN inventory_balances b ON b.company_id=c.company_id
            AND b.warehouse_id=c.warehouse_id AND b.variant_id=bc.component_variant_id
          WHERE bc.bundle_variant_id=v.id),0)
        ELSE MAX(0,COALESCE(i.on_hand-i.reserved,0)) END AS available
      FROM carts c JOIN cart_items ci ON ci.cart_id=c.id
      JOIN product_variants v ON v.id=ci.variant_id JOIN products p ON p.id=v.product_id
      LEFT JOIN inventory_balances i ON i.company_id=c.company_id AND i.warehouse_id=c.warehouse_id AND i.variant_id=v.id
      LEFT JOIN companies co ON co.id=c.company_id
      LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
        AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id AND cp.variant_id=v.id
          AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN price_lists pl ON pl.is_default=1
      LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
        AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
        AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
          AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      WHERE c.user_id=? ORDER BY p.name_ar`).all(userId);
  }
  setCartItem(userId:string,variantId:string,quantity:number,companyId:string,warehouseId:string) {
    if(!this.canShopCompany(userId,companyId))
      throw new ForbiddenException('Company access required');
    if(!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=? AND is_active=1').get(warehouseId,companyId))
      throw new NotFoundException('Warehouse not found in company');
    const variant=this.db.prepare(`SELECT v.id,v.item_kind,p.status,COALESCE(i.on_hand-i.reserved,0) AS available
      FROM product_variants v JOIN products p ON p.id=v.product_id
      LEFT JOIN inventory_balances i ON i.company_id=? AND i.warehouse_id=? AND i.variant_id=v.id
      WHERE v.id=? AND v.is_active=1`).get(companyId,warehouseId,variantId) as
      {id:string;item_kind:string;status:string;available:number}|undefined;
    if(!variant||variant.status!=='active') throw new NotFoundException('Active product variant not found');
    if(quantity>this.available(companyId,warehouseId,variant.id,variant.item_kind,variant.available))
      throw new ConflictException('Requested quantity exceeds current warehouse availability');
    let cart=this.db.prepare('SELECT id,company_id,warehouse_id FROM carts WHERE user_id=?').get(userId) as
      {id:string;company_id:string|null;warehouse_id:string|null}|undefined;
    if(!cart) {
      const currency=this.currency.baseCurrency(companyId);
      const id=randomUUID(); this.db.prepare('INSERT INTO carts(id,user_id,currency,company_id,warehouse_id) VALUES(?,?,?,?,?)')
        .run(id,userId,currency,companyId,warehouseId); cart={id,company_id:companyId,warehouse_id:warehouseId};
    } else if(cart.company_id!==companyId||cart.warehouse_id!==warehouseId) {
      const count=(this.db.prepare('SELECT count(*) AS n FROM cart_items WHERE cart_id=?').get(cart.id) as {n:number}).n;
      if(count) throw new ConflictException('An existing cart is bound to another company or warehouse');
      this.db.prepare('UPDATE carts SET company_id=?,warehouse_id=?,currency=? WHERE id=?')
        .run(companyId,warehouseId,this.currency.baseCurrency(companyId),cart.id);
    }
    this.db.prepare(`INSERT INTO cart_items(cart_id,variant_id,quantity) VALUES(?,?,?)
      ON CONFLICT(cart_id,variant_id) DO UPDATE SET quantity=excluded.quantity,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(cart.id,variantId,quantity);
    this.db.prepare("UPDATE carts SET updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(cart.id);
    return this.cart(userId);
  }
  removeCartItem(userId:string,variantId:string):void {
    this.db.prepare(`DELETE FROM cart_items WHERE variant_id=? AND cart_id IN (SELECT id FROM carts WHERE user_id=?)`).run(variantId,userId);
  }
  private checkoutOrder(){return new CheckoutOrder({store:this.store,sales:this.sales,offers:this.offers,commissions:this.commissions,currency:this.currency,delivery:this.delivery,accounting:this.accounting,
    canShopCompany:(a,c)=>this.canShopCompany(a,c),saveCurrencyQuote:(o,c,q)=>this.saveCurrencyQuote(o,c,q),orderDetail:(a,o)=>this.orderDetail(a,o)});}
  checkoutQuote(actor:string,company:string,warehouse:string,delivery:DeliverySelection,coupon?:string){return this.checkoutOrder().quote(actor,company,warehouse,delivery,coupon);}
  checkout(userId:string,addressId:string,key:string,companyId:string,warehouseId:string,quoteCurrency?:string,coupon?:string,price?:ReviewedCheckoutPrice,items?:ReviewedCheckoutItem[],recognition?:string,revision?:string,delivery?:DeliverySelection,reviewedQuoteHash?:string){
    return this.checkoutOrder().checkout(userId,addressId,key,companyId,warehouseId,quoteCurrency,coupon,price,items,recognition,revision,delivery,reviewedQuoteHash);
  }
  orders(userId:string) {
    return this.db.prepare(LINKED_ACCOUNT_ORDERS_SQL).all(userId,userId);
  }
  orderDetail(userId:string,orderId:string) {
    const order=this.db.prepare(`SELECT o.id,o.company_id,o.order_number,o.status,o.currency,o.subtotal_minor,o.discount_minor,o.total_minor,o.address_snapshot,o.created_at,
      o.sales_invoice_id,i.invoice_number,i.status AS invoice_status,q.to_currency AS quoted_currency,
      q.to_amount_minor AS quoted_total_minor,q.rate_numerator AS quote_rate_numerator,
      q.rate_denominator AS quote_rate_denominator,q.effective_at AS quote_rate_at FROM orders o
      LEFT JOIN sales_invoices i ON i.id=o.sales_invoice_id LEFT JOIN order_currency_quotes q ON q.order_id=o.id
      WHERE o.id=? AND (o.user_id=? OR EXISTS(SELECT 1 FROM guest_account_links l
        WHERE l.user_id=? AND l.guest_session_id=o.guest_session_id AND l.company_id=o.company_id))`).get(orderId,userId,userId);
    if(!order) throw new NotFoundException('Order not found');
    const items=this.db.prepare(`SELECT sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor FROM order_items WHERE order_id=?`).all(orderId);
    const discounts=this.db.prepare('SELECT offer_id,discount_minor,currency,funding_party FROM order_offer_lines WHERE order_id=? ORDER BY created_at').all(orderId);
    const companyId=(order as {company_id:string|null}).company_id;
    const shipment=this.shipmentSnapshot(companyId,orderId);
    const aftercare=this.db.prepare('SELECT outstanding_minor,credit_created_minor,refunded_minor,reserved_minor,failure_closure_id FROM invoice_aftercare_balances WHERE invoice_id=(SELECT sales_invoice_id FROM orders WHERE id=?)').get(orderId);
    const receiptCreditApproved=Boolean(this.db.prepare(`SELECT 1 FROM sales_invoices i JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id
      WHERE i.order_id=? AND i.company_id=? AND c.customer_type='credit' AND c.credit_status='approved'`).get(orderId,order.company_id));
    return {...order,...customerReturnProjection(this.db,orderId),items,discounts,shipment,aftercare,receipt_credit_approved:receiptCreditApproved,delivery:publicInvoiceDelivery(this.db,orderId)};
  }
  orderDetailForManager(actorId:string,orderId:string) {
    const order=this.db.prepare('SELECT user_id,company_id,guest_session_id FROM orders WHERE id=?').get(orderId) as {user_id:string;company_id:string|null;guest_session_id:string|null}|undefined;
    if(!order) throw new NotFoundException('Order not found');
    if(order.user_id===actorId||this.db.prepare('SELECT 1 FROM guest_account_links WHERE user_id=? AND guest_session_id=? AND company_id=?')
      .get(actorId,order.guest_session_id,order.company_id)) return this.orderDetail(actorId,orderId);
    if(!order.company_id||!this.hasCompanyPermission(actorId,order.company_id,'orders:read:any')) throw new NotFoundException('Order not found');
    return this.orderDetail(order.user_id,orderId);
  }
  syncOrderSnapshot(actorId:string,orderId:string) { return this.orderDetailForManager(actorId,orderId); }
  changeStatus(actorId:string,orderId:string,status:string,idempotencyKey?:string) {
    const allowed:Record<string,string[]>={pending:['confirmed','cancelled'],confirmed:['processing','cancelled'],processing:['shipped'],shipped:['delivered']};
    if (!Object.values(allowed).some((values) => values.includes(status))) throw new BadRequestException('Invalid order status');
    const statusIdempotency=idempotencyKey?createOrderStatusIdempotency(this.db,actorId,idempotencyKey,orderId,status):undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order=this.db.prepare('SELECT status,sales_invoice_id,company_id FROM orders WHERE id=?').get(orderId) as
        {status:string;sales_invoice_id:string|null;company_id:string|null}|undefined;
      if(!order) throw new NotFoundException('Order not found');
      if(!order.company_id) throw new ConflictException('Order company context is missing');
      if(!this.hasCompanyPermission(actorId,order.company_id,'orders:write')) throw new NotFoundException('Order not found');
      const previous=statusIdempotency?.read();
      if (previous) { this.db.exec('COMMIT'); return previous; }
      if (order.status===status) {
        const result={id:orderId,status};
        statusIdempotency?.save(result);
        this.db.exec('COMMIT'); return result;
      }
      if(!allowed[order.status]?.includes(status)) throw new BadRequestException('Invalid order status transition');
      if(status==='delivered'&&receiptPolicy(this.db,orderId)) throw new ConflictException('Customer receipt acknowledgement required');
      if(status==='shipped') this.assertOrderFullyPaid(order.company_id,orderId);
      if(status==='cancelled') {
        if(order.sales_invoice_id) this.sales.cancelOrderInvoice(orderId,actorId,'إلغاء الطلب قبل الشحن');
        else {
          throw new ConflictException('Cannot safely cancel an order without a linked sales invoice; reconcile inventory first');
        }
        this.commissions.reverseForOrder(order.company_id,orderId,actorId,'إلغاء الطلب وعكس استحقاق العمولة');
      }
      this.db.prepare(`UPDATE orders SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(status,orderId);
      if(status==='shipped') this.createShipment(actorId,orderId,order.company_id);
      if(status==='delivered') {
        if(!this.db.prepare('SELECT 1 FROM shipments WHERE company_id=? AND order_id=?').get(order.company_id,orderId))
          this.createShipment(actorId,orderId,order.company_id);
        this.updateShipmentRecord(actorId,orderId,order.company_id,'delivered');
      }
      this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'order.status_changed','order',?,?)`).run(randomUUID(),actorId,orderId,JSON.stringify({from:order.status,to:status}));
      const result={id:orderId,status};
      statusIdempotency?.save(result);
      this.db.exec('COMMIT'); return result;
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  changeShipmentStatus(actorId:string,orderId:string,status:'in_transit'|'delivery_failed') {
    const allowed:Record<string,string[]>={in_transit:['delivery_failed'],delivery_failed:['in_transit']};
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const order=this.db.prepare('SELECT status,company_id FROM orders WHERE id=?').get(orderId) as
        {status:string;company_id:string|null}|undefined;
      if(!order) throw new NotFoundException('Order not found');
      if(!order.company_id) throw new ConflictException('Order company context is missing');
      if(!this.hasCompanyPermission(actorId,order.company_id,'orders:write')) throw new NotFoundException('Order not found');
      if(order.status!=='shipped') throw new ConflictException('Shipment updates require a shipped order');
      this.assertOrderFullyPaid(order.company_id,orderId);
      let shipment=this.db.prepare('SELECT id,status FROM shipments WHERE company_id=? AND order_id=?').get(order.company_id,orderId) as
        {id:string;status:string}|undefined;
      if(!shipment) {
        this.createShipment(actorId,orderId,order.company_id);
        shipment=this.db.prepare('SELECT id,status FROM shipments WHERE company_id=? AND order_id=?').get(order.company_id,orderId) as
          {id:string;status:string}|undefined;
      }
      if(!shipment) throw new ConflictException('Shipment record is missing; reconcile the order before updating delivery');
      if(shipment.status===status) {
        this.db.exec('COMMIT');
        return this.shipmentSnapshot(order.company_id,orderId);
      }
      if(!allowed[shipment.status]?.includes(status)) throw new BadRequestException('Invalid shipment status transition');
      this.updateShipmentRecord(actorId,orderId,order.company_id,status);
      this.db.exec('COMMIT');
      return this.shipmentSnapshot(order.company_id,orderId);
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  assertCanManageOrders(userId:string,orderId:string) {
    const order=this.db.prepare('SELECT company_id FROM orders WHERE id=?').get(orderId) as {company_id:string|null}|undefined;
    if(!order?.company_id||!this.hasCompanyPermission(userId,order.company_id,'orders:write')) throw new NotFoundException('Order not found');
  }
  previewGuestLink(userId:string,token:string,scope:GuestAccountScopeDto) {
    return previewGuestAccountLink(this.db,userId,token,scope);
  }
  linkGuest(userId:string,token:string,key:string,command:GuestAccountLinkDto) {
    return linkGuestAccount(this.db,userId,token,key,command,(variant,quantity,company,warehouse)=>
      this.setCartItem(userId,variant,quantity,company,warehouse));
  }
  createGuestSession(companyId:string,warehouseId:string) {
    if(!this.db.prepare('SELECT 1 FROM companies WHERE id=? AND is_active=1').get(companyId)) throw new NotFoundException('Company not found');
    if(!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=? AND is_active=1 AND storefront_enabled=1').get(warehouseId,companyId))
      throw new NotFoundException('Storefront warehouse not found');
    const token=randomBytes(32).toString('base64url'),id=randomUUID(),expiresAt=new Date(Date.now()+72*60*60*1000).toISOString();
    this.db.prepare('DELETE FROM guest_sessions WHERE expires_at<=? AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.guest_session_id=guest_sessions.id) AND NOT EXISTS(SELECT 1 FROM guest_account_links l WHERE l.guest_session_id=guest_sessions.id)')
      .run(new Date().toISOString());
    this.db.prepare('INSERT INTO guest_sessions(id,token_hash,company_id,warehouse_id,expires_at) VALUES(?,?,?,?,?)')
      .run(id,createHash('sha256').update(token).digest('hex'),companyId,warehouseId,expiresAt);
    return {sessionToken:token,guestSessionId:id,expiresAt,companyId,warehouseId};
  }
  guestSessionInfo(token:string) {
    const session=this.guestSession(token);
    return {guestSessionId:session.id,companyId:session.company_id,warehouseId:session.warehouse_id,
      expiresAt:session.expires_at,phone_ownership_verified:false,grants_permissions:false};
  }
  guestCart(token:string) {
    const session=this.guestSession(token);
    return this.db.prepare(`SELECT gi.variant_id,gi.quantity,p.name_ar AS product_name,v.name AS variant_name,v.sku,
      v.item_kind,COALESCE(cpr.amount_minor,pr.amount_minor) AS unit_price_minor,COALESCE(cpr.currency,pl.currency) AS currency
      FROM guest_cart_items gi JOIN product_variants v ON v.id=gi.variant_id JOIN products p ON p.id=v.product_id
      LEFT JOIN companies co ON co.id=?
      LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
        AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id AND cp.variant_id=v.id
          AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN price_lists pl ON pl.is_default=1 LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
        AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
        AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
          AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      WHERE gi.guest_session_id=? ORDER BY p.name_ar`).all(session.company_id,session.id);
  }
  setGuestCartItem(token:string,variantId:string,quantity:number) {
    const session=this.guestSession(token);
    const variant=this.db.prepare(`SELECT v.item_kind,p.status,COALESCE(b.on_hand-b.reserved,0) AS available
      FROM product_variants v JOIN products p ON p.id=v.product_id LEFT JOIN inventory_balances b
      ON b.company_id=? AND b.warehouse_id=? AND b.variant_id=v.id WHERE v.id=? AND v.is_active=1`)
      .get(session.company_id,session.warehouse_id,variantId) as {item_kind:string;status:string;available:number}|undefined;
    if(!variant||variant.status!=='active') throw new NotFoundException('Active product variant not found');
    if(quantity>this.available(session.company_id,session.warehouse_id,variantId,variant.item_kind,variant.available))
      throw new ConflictException('Requested quantity exceeds current warehouse availability');
    this.db.prepare(`INSERT INTO guest_cart_items(guest_session_id,variant_id,quantity) VALUES(?,?,?)
      ON CONFLICT(guest_session_id,variant_id) DO UPDATE SET quantity=excluded.quantity,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(session.id,variantId,quantity);
    return this.guestCart(token);
  }
  removeGuestCartItem(token:string,variantId:string) {
    const session=this.guestSession(token);
    this.db.prepare('DELETE FROM guest_cart_items WHERE guest_session_id=? AND variant_id=?').run(session.id,variantId);
  }
  checkoutGuest(token:string,idempotencyKey:string,address:{recipient:string;phone:string;countryCode:string;city:string;addressLine:string},quoteCurrency?:string,couponCode?:string,recognitionPolicy?:string) {
    const session=this.guestSession(token);
    if(idempotencyKey.length<16||idempotencyKey.length>128) throw new BadRequestException('A 16–128 character Idempotency-Key is required');
    if(address.recipient.trim().length<2||address.phone.trim().length<7||address.phone.length>32
      ||!/^[A-Z]{2}$/.test(address.countryCode)||address.city.trim().length<2||address.addressLine.trim().length<5)
      throw new BadRequestException('Complete delivery details are required');
    const targetCurrency=quoteCurrency??this.currency.baseCurrency(session.company_id);
    const requestHash=createHash('sha256').update(JSON.stringify({address,companyId:session.company_id,warehouseId:session.warehouse_id,targetCurrency,couponCode,...(recognitionPolicy?{recognitionPolicy}:{})})).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const scope=`guest-order:${session.id}`;
      const previous=this.db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?')
        .get(scope,idempotencyKey) as {request_hash:string;response_json:string|null}|undefined;
      if(previous) {
        if(previous.request_hash!==requestHash) throw new ConflictException('Idempotency key reused with different request');
        const saved=JSON.parse(previous.response_json??'{}') as {orderId:string};
        const existing=this.orderDetailById(saved.orderId); this.db.exec('COMMIT'); return existing;
      }
      const company=this.db.prepare('SELECT functional_currency,code FROM companies WHERE id=? AND is_active=1').get(session.company_id) as
        {functional_currency:string|null;code:string}|undefined;
      if(!company?.functional_currency) throw new ConflictException('Company functional currency must be configured before sale');
      const lines=this.db.prepare(`SELECT gi.variant_id,gi.quantity,v.sku,v.name AS variant_name,p.name_ar,p.category_id,
        COALESCE(cpr.currency,pl.currency) AS currency,COALESCE(cpr.amount_minor,pr.amount_minor) AS amount_minor
        FROM guest_cart_items gi JOIN product_variants v ON v.id=gi.variant_id JOIN products p ON p.id=v.product_id
        LEFT JOIN companies co ON co.id=?
        LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
          AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id AND cp.variant_id=v.id
            AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        LEFT JOIN price_lists pl ON pl.is_default=1
        LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
          AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
          AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
            AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
        WHERE gi.guest_session_id=? AND v.is_active=1 AND p.status='active' AND COALESCE(cpr.amount_minor,pr.amount_minor) IS NOT NULL`)
        .all(session.company_id,session.id) as
        {variant_id:string;quantity:number;sku:string;variant_name:string;name_ar:string;category_id:string;currency:string;amount_minor:number}[];
      const count=(this.db.prepare('SELECT count(*) AS n FROM guest_cart_items WHERE guest_session_id=?').get(session.id) as {n:number}).n;
      if(!lines.length||lines.length!==count) throw new ConflictException('Guest cart contains unavailable or unpriced items');
      let subtotal=0; for(const line of lines) {
        if(line.currency!==company.functional_currency) throw new ConflictException('Price list currency must match company currency');
        const value=line.quantity*line.amount_minor;if(!Number.isSafeInteger(value)||!Number.isSafeInteger(subtotal+value)) throw new BadRequestException('Order total exceeds supported amount');
        subtotal+=value;
      }
      const customerId=`customer:${session.company_id}:guest`,systemUser=`guest-user-${company.code.toLowerCase()}`;
      const evaluation=this.offers.evaluateForCheckout(session.company_id,{currency:company.functional_currency,subtotalMinor:subtotal,customerId,couponCode,
        lines:lines.map(line=>({variantId:line.variant_id,quantity:line.quantity,unitPriceMinor:line.amount_minor,categoryId:line.category_id}))});
      if(evaluation.totalMinor<=0) throw new ConflictException('A sale must retain a positive total after discounts');
      const orderId=randomUUID(),orderNumber=`AL-${Date.now()}-${randomBytes(3).toString('hex').toUpperCase()}`;
      const snapshot={recipient:address.recipient.trim(),phone:address.phone.trim(),country_code:address.countryCode,
        city:address.city.trim(),address_line:address.addressLine.trim()};
      this.db.prepare(`INSERT INTO orders(id,order_number,user_id,address_snapshot,status,currency,subtotal_minor,discount_minor,total_minor,idempotency_key,
        company_id,warehouse_id,customer_id,guest_session_id) VALUES(?,?,?,?,'pending',?,?,?,?,?,?,?, ?,?)`)
        .run(orderId,orderNumber,systemUser,JSON.stringify(snapshot),company.functional_currency,subtotal,evaluation.discountMinor,evaluation.totalMinor,`guest:${session.id}:${idempotencyKey}`,
          session.company_id,session.warehouse_id,customerId,session.id);
      for(const line of lines) this.db.prepare(`INSERT INTO order_items(id,order_id,variant_id,sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor)
        VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),orderId,line.variant_id,line.sku,`${line.name_ar} — ${line.variant_name}`,
          line.quantity,line.amount_minor,line.quantity*line.amount_minor);
      this.offers.commitForOrder(session.company_id,orderId,customerId,evaluation);
      if(recognitionPolicy==='on_receipt_v1') this.db.prepare('INSERT INTO order_recognition_policies(order_id,company_id) VALUES(?,?)').run(orderId,session.company_id);
      const invoice=this.sales.issueOrderInvoice(orderId,null);
      const commission=this.commissions.accrueForOrder(session.company_id,orderId,null);
      const quote=this.currency.convert(session.company_id,company.functional_currency,targetCurrency,evaluation.totalMinor);
      this.saveCurrencyQuote(orderId,session.company_id,quote);
      this.db.prepare('DELETE FROM guest_cart_items WHERE guest_session_id=?').run(session.id);
      this.db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)')
        .run(scope,idempotencyKey,requestHash,JSON.stringify({orderId}));
      this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,NULL,'guest.order_created','order',?,?)`).run(randomUUID(),orderId,
          JSON.stringify({orderNumber,invoiceId:invoice.id,subtotalMinor:subtotal,discountMinor:evaluation.discountMinor,totalMinor:evaluation.totalMinor,commissionMinor:commission.totalMinor,currency:company.functional_currency}));
      const result=this.orderDetailById(orderId);this.db.exec('COMMIT');return result;
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  guestOrder(token:string,orderId:string) {
    const session=this.guestSession(token);
    const row=this.db.prepare('SELECT id FROM orders WHERE id=? AND guest_session_id=?').get(orderId,session.id);
    if(!row) throw new NotFoundException('Guest order not found');return this.orderDetailById(orderId);
  }
  private guestSession(token:string) {
    const session=activeUnlinkedGuest(this.db,token);
    if(!session) throw new ForbiddenException('Guest session expired or invalid');
    return session;
  }
  private orderDetailById(orderId:string) {
    const order=this.db.prepare(`SELECT o.id,o.company_id,o.order_number,o.status,o.currency,o.subtotal_minor,o.discount_minor,o.total_minor,o.address_snapshot,o.created_at,
      o.sales_invoice_id,i.invoice_number,i.status AS invoice_status,i.paid_minor,q.to_currency AS quoted_currency,
      q.to_amount_minor AS quoted_total_minor,q.rate_numerator AS quote_rate_numerator,
      q.rate_denominator AS quote_rate_denominator,q.effective_at AS quote_rate_at FROM orders o
      LEFT JOIN sales_invoices i ON i.id=o.sales_invoice_id LEFT JOIN order_currency_quotes q ON q.order_id=o.id WHERE o.id=?`)
      .get(orderId);if(!order) throw new NotFoundException('Order not found');
    const items=this.db.prepare('SELECT sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor FROM order_items WHERE order_id=?').all(orderId);
    const discounts=this.db.prepare('SELECT offer_id,discount_minor,currency,funding_party FROM order_offer_lines WHERE order_id=? ORDER BY created_at').all(orderId);
    const companyId=(order as {company_id:string|null}).company_id;
    const shipment=this.shipmentSnapshot(companyId,orderId);
    const aftercare=this.db.prepare('SELECT outstanding_minor,credit_created_minor,refunded_minor,reserved_minor,failure_closure_id FROM invoice_aftercare_balances WHERE invoice_id=(SELECT sales_invoice_id FROM orders WHERE id=?)').get(orderId);
    const receiptCreditApproved=Boolean(this.db.prepare(`SELECT 1 FROM sales_invoices i JOIN customers c ON c.id=i.customer_id AND c.company_id=i.company_id
      WHERE i.order_id=? AND i.company_id=? AND c.customer_type='credit' AND c.credit_status='approved'`).get(orderId,order.company_id));
    return {...order,...customerReturnProjection(this.db,orderId),items,discounts,shipment,aftercare,receipt_credit_approved:receiptCreditApproved,delivery:publicInvoiceDelivery(this.db,orderId)};
  }
  private available(companyId:string,warehouseId:string,variantId:string,kind:string,direct:number) {
    if(kind==='service') return 100;
    if(kind==='stock') return Math.max(0,direct);
    const rows=this.db.prepare(`SELECT bc.quantity,COALESCE(b.on_hand-b.reserved,0) AS available FROM bundle_components bc
      LEFT JOIN inventory_balances b ON b.company_id=? AND b.warehouse_id=? AND b.variant_id=bc.component_variant_id
      WHERE bc.bundle_variant_id=?`).all(companyId,warehouseId,variantId) as {quantity:number;available:number}[];
    return rows.length?Math.min(...rows.map(r=>Math.floor(Math.max(0,r.available)/r.quantity))):0;
  }
  private canShopCompany(userId:string,companyId:string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM companies c JOIN users u ON u.id=? AND u.status='active'
      WHERE c.id=? AND c.is_active=1`).get(userId,companyId));
  }
  private hasCompanyPermission(userId:string,companyId:string,permission:string) {
    return Boolean(this.db.prepare(`SELECT 1 FROM user_company_access a JOIN companies c ON c.id=a.company_id
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
      JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id
      WHERE a.user_id=? AND a.company_id=? AND c.is_active=1 AND p.code=? LIMIT 1`).get(userId,companyId,permission));
  }
  private createShipment(actorId:string,orderId:string,companyId:string) {
    this.assertOrderFullyPaid(companyId,orderId);
    if(this.db.prepare('SELECT 1 FROM shipments WHERE company_id=? AND order_id=?').get(companyId,orderId))
      throw new ConflictException('Shipment already exists for this order');
    const id=randomUUID();
    this.db.prepare("INSERT INTO shipments(id,company_id,order_id,status,created_by) VALUES(?,?,?,'in_transit',?)")
      .run(id,companyId,orderId,actorId);
    this.recordShipmentEvent(actorId,companyId,orderId,id,null,'in_transit');
  }
  private updateShipmentRecord(actorId:string,orderId:string,companyId:string,status:'in_transit'|'delivery_failed'|'delivered') {
    this.assertOrderFullyPaid(companyId,orderId);
    const shipment=this.db.prepare('SELECT id,status FROM shipments WHERE company_id=? AND order_id=?').get(companyId,orderId) as
      {id:string;status:string}|undefined;
    if(!shipment) throw new ConflictException('Shipment record is missing; reconcile the order before updating delivery');
    if(shipment.status==='delivered') throw new ConflictException('Delivered shipment is final');
    this.db.prepare("UPDATE shipments SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE company_id=? AND id=?")
      .run(status,companyId,shipment.id);
    this.recordShipmentEvent(actorId,companyId,orderId,shipment.id,shipment.status,status);
  }
  private recordShipmentEvent(actorId:string,companyId:string,orderId:string,shipmentId:string,from:string|null,to:string) {
    this.db.prepare('INSERT INTO shipment_events(id,company_id,shipment_id,status,actor_user_id) VALUES(?,?,?,?,?)')
      .run(randomUUID(),companyId,shipmentId,to,actorId);
    this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,'shipment.status_changed','shipment',?,?)`)
      .run(randomUUID(),actorId,shipmentId,JSON.stringify({companyId,orderId,from,to}));
  }
  private shipmentSnapshot(companyId:string|null,orderId:string) {
    if(!companyId) return null;
    if(!receiptPolicy(this.db,orderId)&&!this.isOrderFullyPaid(companyId,orderId)) return null;
    const shipment=this.db.prepare('SELECT id,company_id,order_id,status,created_at,updated_at FROM shipments WHERE company_id=? AND order_id=?')
      .get(companyId,orderId);
    if(!shipment) return null;
    const events=this.db.prepare('SELECT status,created_at FROM shipment_events WHERE company_id=? AND shipment_id=? ORDER BY rowid')
      .all(companyId,shipment.id);
    return {...shipment,events};
  }
  private isOrderFullyPaid(companyId:string,orderId:string) {
    const invoice=this.db.prepare(`SELECT i.status,i.total_minor,i.paid_minor FROM orders o
      JOIN sales_invoices i ON i.id=o.sales_invoice_id AND i.company_id=o.company_id
      WHERE o.id=? AND o.company_id=?`).get(orderId,companyId) as
      {status:string;total_minor:number;paid_minor:number}|undefined;
    return Boolean(invoice&&invoice.status==='paid'&&invoice.paid_minor>=invoice.total_minor);
  }
  private assertOrderFullyPaid(companyId:string,orderId:string) {
    if(!receiptPolicy(this.db,orderId)&&!this.isOrderFullyPaid(companyId,orderId))
      throw new ConflictException('Order must be fully paid before shipment or delivery updates');
  }
  private saveCurrencyQuote(orderId:string,companyId:string,quote:ReturnType<CurrencyService['convert']>){
    this.db.prepare(`INSERT INTO order_currency_quotes(order_id,company_id,from_currency,to_currency,from_amount_minor,to_amount_minor,
      rate_numerator,rate_denominator,source_rate_numerator,source_rate_denominator,target_rate_numerator,target_rate_denominator,effective_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(orderId,companyId,quote.fromCurrency,quote.toCurrency,quote.fromAmountMinor,quote.toAmountMinor,
      quote.rateNumerator,quote.rateDenominator,quote.sourceRate.numerator,quote.sourceRate.denominator,
      quote.targetRate.numerator,quote.targetRate.denominator,quote.effectiveAt);
  }
}
