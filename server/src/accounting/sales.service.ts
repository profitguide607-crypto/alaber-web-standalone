import { invoiceBases, returnedShare } from './invoice-bases';
import { invoiceDelivery, invoiceRevenueLines } from './delivery-invoice';
import { deferInvoiceLines, receiptPolicy } from './receipt-accounting';
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountingService, JournalLineInput } from './accounting.service';
import { DatabaseService } from '../database.service';
import { TaxPolicyService } from './tax-policy.service';

type OrderRow={id:string;company_id:string;warehouse_id:string;customer_id:string;currency:string;subtotal_minor:number;discount_minor:number;total_minor:number};
type StockPart={variant_id:string;quantity:number};
export function invoiceLineAmounts(sourceLineTotalMinor:number,discountedBaseMinor:number,taxMinor:number,inclusive:boolean) {
  const netLineTotalMinor=inclusive?discountedBaseMinor-taxMinor:discountedBaseMinor;
  if(!Number.isSafeInteger(sourceLineTotalMinor)||sourceLineTotalMinor<0||!Number.isSafeInteger(netLineTotalMinor)||netLineTotalMinor<0)
    throw new ConflictException('Invoice line amounts must be valid non-negative minor-unit integers');
  return {lineTotalMinor:sourceLineTotalMinor,netLineTotalMinor};
}
@Injectable()
export class SalesService {
  private readonly tax:TaxPolicyService;
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService,tax?:TaxPolicyService) { this.tax=tax??new TaxPolicyService(store,accounting); }
  private get db(){return this.store.database;}
  issueOrderInvoice(orderId:string,actorId:string|null,sourceType:'store_order'|'manual_admin'='store_order',settlement:'credit'|'cash'='credit',taxDate?:string) {
    const order=this.db.prepare(`SELECT id,company_id,warehouse_id,customer_id,currency,subtotal_minor,discount_minor,total_minor
      FROM orders WHERE id=?`).get(orderId) as OrderRow|undefined;
    if (!order?.company_id||!order.warehouse_id||!order.customer_id) throw new ConflictException('Order requires company, warehouse and customer context');
    const company=this.db.prepare('SELECT functional_currency FROM companies WHERE id=?').get(order.company_id) as {functional_currency:string|null}|undefined;
    if (!company?.functional_currency) throw new ConflictException('Configure company functional currency before sale');
    if (company.functional_currency!==order.currency) throw new ConflictException('Order price currency differs from company functional currency');
    const orderLines=this.db.prepare(`SELECT oi.id,oi.variant_id,oi.sku_snapshot,oi.name_snapshot,oi.quantity,
      oi.unit_price_minor,oi.line_total_minor,v.item_kind FROM order_items oi
      JOIN product_variants v ON v.id=oi.variant_id WHERE oi.order_id=? ORDER BY oi.variant_id`).all(orderId) as
      {id:string;variant_id:string;sku_snapshot:string;name_snapshot:string;quantity:number;unit_price_minor:number;line_total_minor:number;item_kind:string}[];
    if (!orderLines.length||orderLines.reduce((sum,l)=>sum+l.line_total_minor,0)!==order.subtotal_minor)
      throw new ConflictException('Order line subtotal does not match the invoice');
    const delivery=invoiceDelivery(this.db,orderId);
    const taxItems=invoiceBases(orderLines,order.total_minor,delivery?.service_variant_id);
    const tax=this.tax.calculate(order.company_id,'sales',taxDate??new Date().toISOString().slice(0,10),taxItems);
    const grossTotal=tax.grossMinor;
    const inclusive=tax.priceMode==='inclusive';
    const customer=settlement==='credit'
      ? this.accounting.creditCapacity(order.company_id,order.customer_id,grossTotal)
      : this.db.prepare('SELECT receivable_account_id FROM customers WHERE id=? AND company_id=?').get(order.customer_id,order.company_id) as {receivable_account_id:string};
    const required=new Map<string,number>();
    for(const line of orderLines) for(const part of this.parts(line.variant_id,line.quantity))
      required.set(part.variant_id,(required.get(part.variant_id)??0)+part.quantity);
    const stock=new Map<string,{quantity:number;unitCost:number;totalCost:number}>();
    for(const [variantId,quantity] of required) {
      const balance=this.db.prepare(`SELECT on_hand,reserved,average_cost_minor FROM inventory_balances
        WHERE company_id=? AND warehouse_id=? AND variant_id=?`).get(order.company_id,order.warehouse_id,variantId) as
        {on_hand:number;reserved:number;average_cost_minor:number|null}|undefined;
      if(!balance||balance.on_hand-balance.reserved<quantity||balance.average_cost_minor===null)
        throw new ConflictException(`Insufficient or unvalued stock for component ${variantId}`);
      stock.set(variantId,{quantity,unitCost:balance.average_cost_minor,totalCost:quantity*balance.average_cost_minor});
    }
    const invoiceId=randomUUID(),period=new Date().toISOString().slice(0,7);
    const invoiceNumber=this.accounting.nextNumber(order.company_id,'invoice',period,'SI');
    this.db.prepare(`INSERT INTO sales_invoices(id,company_id,warehouse_id,customer_id,order_id,invoice_number,currency,subtotal_minor,discount_minor,total_minor,gross_subtotal_minor,source_type,net_subtotal_minor,tax_total_minor,tax_policy_revision,tax_price_mode,settlement_method)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(invoiceId,order.company_id,order.warehouse_id,order.customer_id,orderId,invoiceNumber,
        order.currency,grossTotal,order.discount_minor,grossTotal,order.subtotal_minor,sourceType,tax.netMinor,tax.taxMinor,tax.revision,tax.priceMode,settlement);
    const discountLines=this.db.prepare(`SELECT ool.offer_id,ool.discount_minor,ool.currency,ool.funding_party,o.offer_type
      FROM order_offer_lines ool JOIN marketplace_offers o ON o.id=ool.offer_id WHERE ool.order_id=? ORDER BY ool.id`).all(orderId) as
      {offer_id:string;discount_minor:number;currency:string;funding_party:string;offer_type:string}[];
    const addDiscount=this.db.prepare(`INSERT INTO sales_invoice_discount_lines(id,invoice_id,offer_id,description,discount_minor,currency,funding_party)
      VALUES(?,?,?,?,?,?,?)`);
    for (const discount of discountLines) addDiscount.run(randomUUID(),invoiceId,discount.offer_id,`خصم ${discount.offer_type}`,discount.discount_minor,discount.currency,discount.funding_party);
    const invoiceLine=this.db.prepare(`INSERT INTO sales_invoice_lines(id,invoice_id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor,tax_rule_id,tax_rate_bps,tax_treatment)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const taxLine=this.db.prepare(`INSERT INTO sales_invoice_tax_lines(id,invoice_id,invoice_line_id,tax_rule_id,code,name_ar,tax_type,treatment,rate_bps,taxable_base_minor,tax_amount_minor,account_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
    const costLine=this.db.prepare(`INSERT INTO sales_invoice_stock_lines(id,invoice_line_id,component_variant_id,quantity,unit_cost_minor,total_cost_minor,warehouse_id)
      VALUES(?,?,?,?,?,?,?)`);
    const warehouse=this.db.prepare('SELECT inventory_account_id,cost_center_id FROM warehouses WHERE company_id=? AND id=?')
      .get(order.company_id,order.warehouse_id) as {inventory_account_id:string;cost_center_id:string|null}|undefined;
    if (!warehouse) throw new NotFoundException('Warehouse not found');
    const inventoryAccount=warehouse.inventory_account_id,costCenterId=warehouse.cost_center_id??undefined;
    let totalCost=0;
    for (const line of orderLines) {
      const lineId=randomUUID();
      const taxes=tax.lines.filter(t=>t.itemKey===line.id),lineTax=taxes.reduce((n,t)=>n+t.taxMinor,0),firstTax=taxes.find(t=>t.taxMinor>0)||taxes[0];
      const lineBase=taxItems.find(item=>item.key===line.id)!.baseMinor;
      const amounts=invoiceLineAmounts(line.line_total_minor,lineBase,lineTax,inclusive);
      invoiceLine.run(lineId,invoiceId,line.variant_id,line.sku_snapshot,line.name_snapshot,line.item_kind,line.quantity,line.unit_price_minor,amounts.lineTotalMinor,amounts.netLineTotalMinor,lineTax,firstTax?.ruleId??null,firstTax?.rateBps??null,firstTax?.treatment??null);
      for(const t of taxes) taxLine.run(randomUUID(),invoiceId,lineId,t.ruleId,t.code,t.nameAr,t.taxType,t.treatment,t.rateBps,t.baseMinor,t.taxMinor,t.accountId);
      for (const part of this.parts(line.variant_id,line.quantity)) {
        const {variant_id:variantId,quantity:qty}=part;
        const stockValue=stock.get(variantId)!;
        const lineCost=qty*stockValue.unitCost;
        if (!Number.isSafeInteger(lineCost)||!Number.isSafeInteger(totalCost+lineCost)) throw new BadRequestException('Cost total exceeds safe integer range');
        totalCost+=lineCost;
        costLine.run(randomUUID(),lineId,variantId,qty,stockValue.unitCost,lineCost,order.warehouse_id);
      }
    }
    const lines=[];
    if (grossTotal>0) {
      lines.push({accountId:customer.receivable_account_id,debitMinor:grossTotal,description:`ذمم فاتورة ${invoiceNumber}`,costCenterId});
      lines.push(...invoiceRevenueLines(this.db,this.accounting,order.company_id,orderId,invoiceId,tax.netMinor,costCenterId));
      const outputTotals=new Map<string,number>(); for(const t of tax.lines) if(t.taxMinor>0) outputTotals.set(t.accountId,(outputTotals.get(t.accountId)??0)+t.taxMinor);
      for(const [accountId,amount] of outputTotals) lines.push({accountId,creditMinor:amount,description:`ضريبة مخرجات ${invoiceNumber}`,costCenterId});
    }
    if (totalCost>0) {
      lines.push({accountId:this.accounting.accountId(order.company_id,'cogs'),debitMinor:totalCost,description:`تكلفة بضاعة ${invoiceNumber}`,costCenterId});
      lines.push({accountId:inventoryAccount,creditMinor:totalCost,description:`صرف مخزون ${invoiceNumber}`,costCenterId});
    }
    if(receiptPolicy(this.db,orderId)&&stock.size>0&&totalCost===0) throw new ConflictException('Configure positive physical-stock valuation before deferred receipt checkout');
    const postingLines=deferInvoiceLines(this.db,order.company_id,orderId,lines,totalCost,inventoryAccount,costCenterId);
    if (!lines.length) throw new ConflictException('A zero-value service invoice cannot be posted');
    const journal=postingLines.length?this.accounting.postEntryInTransaction(order.company_id,actorId,{currency:order.currency,
      description:`فاتورة بيع ${invoiceNumber}`,lines:postingLines},{type:'sales_invoice',id:invoiceId}):null;
    this.db.prepare('UPDATE sales_invoices SET journal_entry_id=?,tax_display_mode=? WHERE id=?').run(journal?.id??null,tax.displayMode,invoiceId);
    for (const [variantId,movement] of stock) this.db.prepare(`INSERT INTO inventory_movements(id,company_id,warehouse_id,variant_id,movement_type,quantity_delta,
      unit_cost_minor,source_type,source_id,created_by,journal_entry_id) VALUES(?,?,?,?,'sale',?,?,'sales_invoice',?,?,?)`)
      .run(randomUUID(),order.company_id,order.warehouse_id,variantId,-movement.quantity,movement.unitCost,
        `${invoiceId}:${variantId}`,actorId,journal!.id);
    this.db.prepare(`UPDATE sales_invoices SET status='issued',issued_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`)
      .run(invoiceId);
    this.db.prepare('UPDATE orders SET sales_invoice_id=? WHERE id=?').run(invoiceId,orderId);
    this.accounting.audit(actorId,'sales.invoice_issued','sales_invoice',invoiceId,{invoiceNumber,orderId,totalMinor:grossTotal,netMinor:tax.netMinor,taxMinor:tax.taxMinor,costMinor:totalCost});
    return {id:invoiceId,invoiceNumber,status:'issued',currency:order.currency,subtotalMinor:tax.netMinor,discountMinor:order.discount_minor,taxMinor:tax.taxMinor,totalMinor:grossTotal,costMinor:totalCost,journalEntryId:journal?.id??null};
  }
  createManualInvoice(actorId:string,companyId:string,input:{warehouseId:string;customerId:string;paymentMethod:'cash'|'credit';lines:{variantId:string;quantity:number;unitPriceMinor:number}[];idempotencyKey:string}) {
    this.accounting.assertCompanyPermission(actorId,companyId,'accounting:write');
    if(input.paymentMethod==='cash') this.accounting.assertCompanyPermission(actorId,companyId,'payments:write');
    this.accounting.assertWarehouseCostCenterAccess(actorId,companyId,input.warehouseId);
    if(input.idempotencyKey.length<16||input.idempotencyKey.length>128||!input.lines.length||input.lines.length>100)
      throw new BadRequestException('Manual invoice key and 1–100 lines are required');
    const lines=[...input.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId));
    if(new Set(lines.map(line=>line.variantId)).size!==lines.length||lines.some(line=>!Number.isSafeInteger(line.quantity)||line.quantity<1||!Number.isSafeInteger(line.unitPriceMinor)||line.unitPriceMinor<0))
      throw new BadRequestException('Manual invoice lines must be unique with valid positive quantities and non-negative prices');
    const requestHash=createHash('sha256').update(JSON.stringify({companyId,warehouseId:input.warehouseId,customerId:input.customerId,paymentMethod:input.paymentMethod,lines})).digest('hex');
    return this.transaction(()=>{
      const prior=this.db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?')
        .get(`manual-sales:${companyId}`,input.idempotencyKey) as {request_hash:string;response_json:string|null}|undefined;
      if(prior){if(prior.request_hash!==requestHash) throw new ConflictException('Idempotency key reused with different manual invoice');return JSON.parse(prior.response_json??'{}') as Record<string,unknown>;}
      const company=this.db.prepare('SELECT code,functional_currency FROM companies WHERE id=? AND is_active=1').get(companyId) as {code:string;functional_currency:string|null}|undefined;
      if(!company?.functional_currency) throw new ConflictException('Company functional currency is not configured');
      if(!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=? AND is_active=1').get(input.warehouseId,companyId)) throw new NotFoundException('Warehouse not found in company');
      const customer=this.db.prepare('SELECT customer_type,credit_status FROM customers WHERE id=? AND company_id=?').get(input.customerId,companyId) as
        {customer_type:string;credit_status:string}|undefined;
      if(!customer) throw new NotFoundException('Customer account not found');
      if(input.paymentMethod==='credit'&&(customer.customer_type!=='credit'||customer.credit_status!=='approved'))
        throw new ForbiddenException('Manual credit sale requires an approved credit customer');
      const variantRows=lines.map(line=>this.db.prepare(`SELECT v.id,v.sku,v.name,v.item_kind,p.name_ar,p.status FROM product_variants v JOIN products p ON p.id=v.product_id
        WHERE v.id=? AND v.is_active=1 AND p.status='active'`).get(line.variantId) as
        {id:string;sku:string;name:string;item_kind:string;name_ar:string;status:string}|undefined);
      if(variantRows.some(row=>!row)) throw new NotFoundException('One or more active product variants were not found');
      const subtotal=lines.reduce((sum,line)=>sum+line.quantity*line.unitPriceMinor,0);
      if(!Number.isSafeInteger(subtotal)) throw new BadRequestException('Manual invoice total exceeds supported amount');
      if(subtotal===0) throw new BadRequestException('Zero-value manual invoices are not supported; a free-issue accounting workflow must be designed separately');
      const orderId=randomUUID(),orderNumber=`MAN-${Date.now()}-${randomUUID().slice(0,8).toUpperCase()}`;
      const systemUser=`guest-user-${company.code.toLowerCase()}`;
      this.db.prepare(`INSERT INTO orders(id,order_number,user_id,address_snapshot,status,currency,subtotal_minor,discount_minor,total_minor,idempotency_key,company_id,warehouse_id,customer_id,source_type)
        VALUES(?,?,?,'{}','pending',?,?,?,?,?,?,?,?,'manual_admin')`).run(orderId,orderNumber,systemUser,company.functional_currency,subtotal,0,subtotal,`manual:${input.idempotencyKey}`,companyId,input.warehouseId,input.customerId);
      const add=this.db.prepare(`INSERT INTO order_items(id,order_id,variant_id,sku_snapshot,name_snapshot,quantity,unit_price_minor,line_total_minor) VALUES(?,?,?,?,?,?,?,?)`);
      for(const [index,line] of lines.entries()){const row=variantRows[index]!;add.run(randomUUID(),orderId,line.variantId,row.sku,`${row.name_ar} — ${row.name}`,line.quantity,line.unitPriceMinor,line.quantity*line.unitPriceMinor);}
      const invoice=this.issueOrderInvoice(orderId,actorId,'manual_admin',input.paymentMethod);
      const receiptId=input.paymentMethod==='cash'?this.postCashReceipt(invoice.id,companyId,input.customerId,invoice.totalMinor,actorId,input.idempotencyKey):null;
      const response={...invoice,status:receiptId?'paid':invoice.status,sourceType:'manual_admin',paymentMethod:input.paymentMethod,receiptId};
      this.db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)')
        .run(`manual-sales:${companyId}`,input.idempotencyKey,requestHash,JSON.stringify(response));
      return response;
    });
  }
  private postCashReceipt(invoiceId:string,companyId:string,customerId:string,amountMinor:number,actorId:string,idempotencyKey:string) {
    if(amountMinor<=0) return null;
    const customer=this.db.prepare('SELECT receivable_account_id FROM customers WHERE id=? AND company_id=?').get(customerId,companyId) as {receivable_account_id:string}|undefined;
    const invoice=this.db.prepare('SELECT currency,warehouse_id FROM sales_invoices WHERE id=? AND company_id=?').get(invoiceId,companyId) as {currency:string;warehouse_id:string}|undefined;
    if(!customer||!invoice) throw new NotFoundException('Manual invoice customer or invoice not found');
    const warehouse=this.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=? AND company_id=?').get(invoice.warehouse_id,companyId) as {cost_center_id:string|null};
    const journal=this.accounting.postEntryInTransaction(companyId,actorId,{currency:invoice.currency,description:`تحصيل نقدي للفاتورة ${invoiceId}`,
      lines:[{accountId:this.accounting.accountId(companyId,'cash'),debitMinor:amountMinor,costCenterId:warehouse.cost_center_id??undefined},{accountId:customer.receivable_account_id,creditMinor:amountMinor,costCenterId:warehouse.cost_center_id??undefined}]},{type:'payment_receipt',id:idempotencyKey});
    const receiptId=randomUUID(),number=this.accounting.nextNumber(companyId,'receipt',new Date().toISOString().slice(0,7),'RC');
    this.db.prepare(`INSERT INTO payment_receipts(id,company_id,invoice_id,customer_id,receipt_number,method,currency,amount_minor,journal_entry_id,idempotency_key,received_by)
      VALUES(?,?,?,?,?,'cash',?,?,?,?,?)`).run(receiptId,companyId,invoiceId,customerId,number,invoice.currency,amountMinor,journal.id,idempotencyKey,actorId);
    this.db.prepare("UPDATE sales_invoices SET paid_minor=?,status='paid' WHERE id=?").run(amountMinor,invoiceId);
    return receiptId;
  }
  cancelOrderInvoice(orderId:string,actorId:string,reason:string) {
    const order=this.db.prepare(`SELECT id,company_id,sales_invoice_id FROM orders WHERE id=?`).get(orderId) as
      {id:string;company_id:string|null;sales_invoice_id:string|null}|undefined;
    if (!order?.company_id||!order.sales_invoice_id) throw new NotFoundException('Issued order invoice not found');
    const invoice=this.db.prepare(`SELECT id,journal_entry_id,status,paid_minor,company_id FROM sales_invoices WHERE id=?`).get(order.sales_invoice_id) as
      {id:string;journal_entry_id:string|null;status:string;paid_minor:number;company_id:string}|undefined;
    if (!invoice||!invoice.journal_entry_id||!['issued'].includes(invoice.status)||invoice.paid_minor!==0)
      throw new ConflictException('Only unpaid, unshipped invoices may be cancelled; paid/returned sales need a refund workflow');
    const reversal=this.accounting.reverseEntryInTransaction(actorId,invoice.company_id,invoice.journal_entry_id,reason);
    const parts=this.db.prepare(`SELECT component_variant_id AS variant_id,sum(quantity) AS quantity,
      sum(total_cost_minor) AS total_cost_minor FROM sales_invoice_stock_lines
      WHERE invoice_line_id IN (SELECT id FROM sales_invoice_lines WHERE invoice_id=?) GROUP BY component_variant_id`)
      .all(invoice.id) as {variant_id:string;quantity:number;total_cost_minor:number}[];
    for (const part of parts) {
      const balance=this.db.prepare(`SELECT on_hand,average_cost_minor FROM inventory_balances
        WHERE company_id=? AND warehouse_id=(SELECT warehouse_id FROM sales_invoices WHERE id=?) AND variant_id=?`)
        .get(invoice.company_id,invoice.id,part.variant_id) as {on_hand:number;average_cost_minor:number|null}|undefined;
      if (!balance) throw new ConflictException('Warehouse stock row is missing during invoice reversal');
      const warehouseId=(this.db.prepare('SELECT warehouse_id FROM sales_invoices WHERE id=?').get(invoice.id) as {warehouse_id:string}).warehouse_id;
      this.db.prepare(`INSERT INTO inventory_movements(id,company_id,warehouse_id,variant_id,movement_type,quantity_delta,unit_cost_minor,source_type,source_id,created_by,journal_entry_id)
        VALUES(?,?,?,?,'sale_reversal',?,?, 'invoice_reversal',?,?,?)`)
        .run(randomUUID(),invoice.company_id,warehouseId,part.variant_id,part.quantity,Math.round(part.total_cost_minor/part.quantity),
          `${invoice.id}:${part.variant_id}`,actorId,reversal.id);
    }
    this.db.prepare("UPDATE sales_invoices SET status='cancelled' WHERE id=?").run(invoice.id);
    this.accounting.audit(actorId,'sales.invoice_cancelled','sales_invoice',invoice.id,{orderId,reason:reason.trim(),reversalJournalId:reversal.id});
    return {invoiceId:invoice.id,status:'cancelled',reversalJournalId:reversal.id};
  }
  invoice(companyId:string,invoiceId:string) {
    const invoice=this.db.prepare(`SELECT i.*,c.display_name AS customer_name,o.order_number,o.address_snapshot FROM sales_invoices i
      JOIN customers c ON c.id=i.customer_id JOIN orders o ON o.id=i.order_id WHERE i.id=? AND i.company_id=?`).get(invoiceId,companyId);
    if (!invoice) throw new NotFoundException('Invoice not found');
    const lines=this.db.prepare(`SELECT id,variant_id,sku_snapshot,description_snapshot,item_kind,quantity,unit_price_minor,line_total_minor,net_line_total_minor,tax_total_minor
      FROM sales_invoice_lines WHERE invoice_id=? ORDER BY rowid`).all(invoiceId);
    const discounts=this.db.prepare(`SELECT offer_id,description,discount_minor,currency,funding_party
      FROM sales_invoice_discount_lines WHERE invoice_id=? ORDER BY rowid`).all(invoiceId);
    const taxes=this.db.prepare(`SELECT code,name_ar,tax_type,treatment,rate_bps,taxable_base_minor,tax_amount_minor,account_id
      FROM sales_invoice_tax_lines WHERE invoice_id=? ORDER BY rowid`).all(invoiceId);
    const aftercare=this.db.prepare('SELECT * FROM invoice_aftercare_balances WHERE invoice_id=?').get(invoiceId);
    return {invoice,lines,discounts,taxes,aftercare,delivery:invoiceDelivery(this.db,(invoice as {order_id:string}).order_id)};
  }
  openInvoices(userId:string,companyId:string,query='',limit=100) {
    this.accounting.assertCompanyPermission(userId,companyId,'payments:write');
    const term=query.trim();
    if(term.length>100||!Number.isInteger(limit)||limit<1||limit>200) throw new BadRequestException('Invalid invoice search or limit');
    const escaped=term.replaceAll('\\','\\\\').replaceAll('%','\\%').replaceAll('_','\\_');
    const pattern=`%${escaped}%`;
    const warehouseIds=this.accounting.warehouseIdsInScope(userId,companyId);
    if(warehouseIds?.length===0)return [];
    const warehouseFilter=warehouseIds===null?'':` AND i.warehouse_id IN (${warehouseIds.map(()=>'?').join(',')})`;
    const parameters=warehouseIds===null?[companyId,term,pattern,pattern,pattern,limit]:
      [companyId,...warehouseIds,term,pattern,pattern,pattern,limit];
    const rows=this.db.prepare(`SELECT i.id,i.warehouse_id,i.invoice_number,o.order_number,c.display_name AS customer_name,
      i.currency,i.total_minor,i.paid_minor,(SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=i.id) AS outstanding_minor,i.issued_at
      FROM sales_invoices i JOIN orders o ON o.id=i.order_id JOIN customers c ON c.id=i.customer_id
      WHERE i.company_id=?${warehouseFilter} AND i.status IN ('issued','partially_paid') AND (SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=i.id)>0
        AND (?='' OR i.invoice_number LIKE ? ESCAPE '\\' OR o.order_number LIKE ? ESCAPE '\\' OR c.display_name LIKE ? ESCAPE '\\')
      ORDER BY i.issued_at DESC,i.invoice_number DESC LIMIT ?`)
      .all(...parameters) as {id:string;warehouse_id:string;invoice_number:string;order_number:string;
        customer_name:string;currency:string;total_minor:number;paid_minor:number;outstanding_minor:number;issued_at:string}[];
    return rows.map(({warehouse_id,...invoice})=>invoice);
  }
  manualInvoiceOptions(userId:string,companyId:string) {
    this.accounting.assertCompanyPermission(userId,companyId,'accounting:write');
    const warehouseIds=this.accounting.warehouseIdsInScope(userId,companyId);
    const warehouseFilter=warehouseIds===null?'':` AND id IN (${warehouseIds.map(()=>'?').join(',')})`;
    const warehouses=warehouseIds?.length===0?[]:this.db.prepare(`SELECT id,code,name_ar,name_en
      FROM warehouses WHERE company_id=? AND is_active=1${warehouseFilter} ORDER BY is_default DESC,code`)
      .all(companyId,...(warehouseIds??[]));
    const variants=this.db.prepare(`SELECT v.id AS variant_id,v.sku AS variant_sku,v.name AS variant_name,
      p.sku AS product_sku,p.name_ar AS product_name_ar,p.name_en AS product_name_en,
      price.amount_minor AS unit_price_minor,COALESCE(price.currency,co.functional_currency) AS currency
      FROM product_variants v JOIN products p ON p.id=v.product_id JOIN companies co ON co.id=?
      LEFT JOIN company_product_prices price ON price.company_id=co.id AND price.variant_id=v.id
        AND price.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id
          AND cp.variant_id=v.id AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      WHERE v.is_active=1 AND p.status='active' ORDER BY p.name_ar,v.sku LIMIT 500`).all(companyId);
    return {warehouses,variants};
  }
  invoiceReport(userId:string,companyId:string,filters:{query?:string;customerId?:string;variantId?:string;from?:string;to?:string;paymentMethod?:string;sourceType?:string;limit?:number}) {
    this.accounting.assertCompanyPermission(userId,companyId,'accounting:read');
    const limit=filters.limit??200, term=(filters.query??'').trim();
    if(term.length>100||!Number.isInteger(limit)||limit<1||limit>500) throw new BadRequestException('Invalid invoice report filters');
    for(const date of [filters.from,filters.to]) if(date!==undefined&&!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BadRequestException('Invoice report dates must be ISO dates');
    if(filters.from&&filters.to&&filters.from>filters.to) throw new BadRequestException('Invoice report from must not be later than to');
    if(filters.paymentMethod&& !['cash','credit'].includes(filters.paymentMethod)) throw new BadRequestException('Unsupported payment method filter');
    if(filters.sourceType&& !['store_order','manual_admin'].includes(filters.sourceType)) throw new BadRequestException('Unsupported invoice source filter');
    const where=['i.company_id=?']; const values:any[]=[companyId];
    const warehouseIds=this.accounting.warehouseIdsInScope(userId,companyId);
    if(warehouseIds?.length===0)return [];
    if(warehouseIds){where.push(`i.warehouse_id IN (${warehouseIds.map(()=>'?').join(',')})`);values.push(...warehouseIds);}
    if(term){const escaped=term.replaceAll('\\','\\\\').replaceAll('%','\\%').replaceAll('_','\\_');where.push("(i.invoice_number LIKE ? ESCAPE '\\' OR o.order_number LIKE ? ESCAPE '\\' OR c.display_name LIKE ? ESCAPE '\\')");values.push(`%${escaped}%`,`%${escaped}%`,`%${escaped}%`);}
    if(filters.customerId){where.push('i.customer_id=?');values.push(filters.customerId);}
    if(filters.variantId){where.push('EXISTS (SELECT 1 FROM sales_invoice_lines ilf WHERE ilf.invoice_id=i.id AND ilf.variant_id=?)');values.push(filters.variantId);}
    if(filters.from){where.push('date(i.issued_at)>=?');values.push(filters.from);}
    if(filters.to){where.push('date(i.issued_at)<=?');values.push(filters.to);}
    if(filters.sourceType){where.push('i.source_type=?');values.push(filters.sourceType);}
    if(filters.paymentMethod){where.push('i.settlement_method=?');values.push(filters.paymentMethod);}
    const rows=this.db.prepare(`SELECT i.id,i.invoice_number,i.source_type,i.status,i.customer_id,c.display_name AS customer_name,i.warehouse_id,o.order_number,
      i.currency,i.subtotal_minor,i.discount_minor,i.total_minor,i.paid_minor,(SELECT outstanding_minor FROM invoice_aftercare_balances WHERE invoice_id=i.id) AS outstanding_minor,i.issued_at,
      (SELECT group_concat(DISTINCT il.variant_id) FROM sales_invoice_lines il WHERE il.invoice_id=i.id) AS variant_ids,
      i.settlement_method AS payment_method
      FROM sales_invoices i JOIN orders o ON o.id=i.order_id JOIN customers c ON c.id=i.customer_id
      WHERE ${where.join(' AND ')} ORDER BY i.issued_at DESC,i.invoice_number DESC LIMIT ?`).all(...values,limit);
    return rows;
  }
  returnInvoice(actorId:string,companyId:string,invoiceId:string,input:{reason:string;lines:{invoiceLineId:string;quantity:number}[];idempotencyKey:string}) {
    this.accounting.assertCompanyPermission(actorId,companyId,'accounting:write');
    const pending=this.db.prepare('SELECT p.recognized_at FROM order_recognition_policies p JOIN sales_invoices i ON i.order_id=p.order_id WHERE i.id=? AND i.company_id=?').get(invoiceId,companyId) as {recognized_at:string|null}|undefined;
    if(pending&&!pending.recognized_at) throw new ConflictException('Receipt recognition required before financial return');
    if(input.reason.trim().length<5||input.reason.length>500||input.idempotencyKey.length<16||input.idempotencyKey.length>128
      ||!input.lines.length||input.lines.length>100) throw new BadRequestException('Return reason, key and 1–100 lines are required');
    const lines=[...input.lines].sort((a,b)=>a.invoiceLineId.localeCompare(b.invoiceLineId));
    if(new Set(lines.map(l=>l.invoiceLineId)).size!==lines.length||lines.some(l=>!Number.isInteger(l.quantity)||l.quantity<1))
      throw new BadRequestException('Return lines must be unique with positive integer quantities');
    const requestHash=createHash('sha256').update(JSON.stringify({invoiceId,reason:input.reason.trim(),lines})).digest('hex');
    return this.transaction(()=>{
      const prior=this.db.prepare(`SELECT id,warehouse_id,request_hash,return_number,amount_minor,cost_minor,customer_credit_minor,journal_entry_id
        FROM sales_returns WHERE company_id=? AND idempotency_key=?`).get(companyId,input.idempotencyKey) as
        {id:string;warehouse_id:string;request_hash:string;return_number:string;amount_minor:number;cost_minor:number;customer_credit_minor:number;journal_entry_id:string}|undefined;
      if(prior) {
        this.accounting.assertWarehouseCostCenterAccess(actorId,companyId,prior.warehouse_id);
        if(prior.request_hash!==requestHash) throw new ConflictException('Idempotency key reused with different return lines');
        return {id:prior.id,returnNumber:prior.return_number,amountMinor:prior.amount_minor,costMinor:prior.cost_minor,
          customerCreditMinor:prior.customer_credit_minor,journalEntryId:prior.journal_entry_id,replayed:true};
      }
      const invoice=this.db.prepare(`SELECT id,company_id,warehouse_id,customer_id,currency,status,paid_minor,total_minor,tax_price_mode,order_id
        FROM sales_invoices WHERE id=? AND company_id=?`).get(invoiceId,companyId) as
        {id:string;company_id:string;warehouse_id:string;customer_id:string;currency:string;status:string;paid_minor:number;total_minor:number;tax_price_mode:string|null;order_id:string}|undefined;
      if(!invoice||!['issued','partially_paid','paid'].includes(invoice.status)) throw new NotFoundException('Issued invoice available for return not found');
      this.accounting.assertWarehouseCostCenterAccess(actorId,companyId,invoice.warehouse_id);
      if(!invoice.tax_price_mode)throw new ConflictException('Legacy invoice return requires financial snapshot review');
      const delivery=invoiceDelivery(this.db,invoice.order_id);
      let shippingNet=0;
      const returnedTaxTotals=new Map<string,number>();
      let amount=0,netAmount=0,taxAmount=0,cost=0;
      const prepared:{invoiceLineId:string;variantId:string;quantity:number;amount:number;cost:number;parts:{variantId:string;quantity:number;unitCost:number;invoiceLineId:string}[]}[]=[];
      for(const line of lines) {
        const source=this.db.prepare(`SELECT id,variant_id,quantity,unit_price_minor,net_line_total_minor,tax_total_minor FROM sales_invoice_lines WHERE id=? AND invoice_id=?`)
          .get(line.invoiceLineId,invoiceId) as {id:string;variant_id:string;quantity:number;unit_price_minor:number;net_line_total_minor:number;tax_total_minor:number}|undefined;
        if(!source) throw new BadRequestException('Return line does not belong to this invoice');
        const returned=this.db.prepare(`SELECT COALESCE(sum(rl.quantity),0) AS quantity,COALESCE(sum(rl.amount_minor),0) AS net FROM sales_return_lines rl
          JOIN sales_returns r ON r.id=rl.sales_return_id WHERE rl.invoice_line_id=?`).get(source.id) as {quantity:number;net:number};
        if(returned.quantity+line.quantity>source.quantity) throw new ConflictException('Returned quantity exceeds invoiced quantity');
        const expectedPrior=Number(BigInt(source.net_line_total_minor)*BigInt(returned.quantity)/BigInt(source.quantity));
        if(returned.net!==expectedPrior)throw new ConflictException('Historical returns differ from cumulative issued net; evidence review required');
        const lineAmount=returnedShare(source.net_line_total_minor,returned.quantity,line.quantity,source.quantity);
        const taxRows=this.db.prepare('SELECT account_id,tax_amount_minor,taxable_base_minor FROM sales_invoice_tax_lines WHERE invoice_line_id=? AND invoice_id=?').all(source.id,invoiceId) as {account_id:string;tax_amount_minor:number;taxable_base_minor:number}[];
        if(taxRows.reduce((n,t)=>n+t.tax_amount_minor,0)!==source.tax_total_minor)throw new ConflictException('Issued tax snapshot does not reconcile');
        const lineTax=taxRows.reduce((n,t)=>{const share=returnedShare(t.tax_amount_minor,returned.quantity,line.quantity,source.quantity);returnedTaxTotals.set(t.account_id,(returnedTaxTotals.get(t.account_id)??0)+share);return n+share;},0),lineGross=lineAmount+lineTax;
        if(!Number.isSafeInteger(lineGross)||!Number.isSafeInteger(amount+lineGross)) throw new BadRequestException('Return value exceeds supported amount');
        amount+=lineGross; netAmount+=lineAmount; taxAmount+=lineTax;
        if(delivery?.service_variant_id===source.variant_id)shippingNet+=lineAmount;
        const componentLines=this.db.prepare(`SELECT component_variant_id,quantity,unit_cost_minor FROM sales_invoice_stock_lines WHERE invoice_line_id=?`)
          .all(source.id) as {component_variant_id:string;quantity:number;unit_cost_minor:number}[];
        const parts=componentLines.map(part=>{
          if(part.quantity%source.quantity!==0) throw new ConflictException('Invoice component quantity cannot be allocated exactly');
          const quantity=line.quantity*(part.quantity/source.quantity),partCost=quantity*part.unit_cost_minor;
          if(!Number.isSafeInteger(partCost)||!Number.isSafeInteger(cost+partCost)) throw new BadRequestException('Return cost exceeds supported amount');
          cost+=partCost; return {variantId:part.component_variant_id,quantity,unitCost:part.unit_cost_minor,invoiceLineId:source.id};
        });
        prepared.push({invoiceLineId:source.id,variantId:source.variant_id,quantity:line.quantity,amount:lineAmount,
          cost:parts.reduce((n,p)=>n+p.quantity*p.unitCost,0),parts});
      }
      if(amount===0&&cost===0) throw new BadRequestException('A return must have a financial value or stock cost');
      const priorReturns=this.db.prepare('SELECT COALESCE(sum(amount_minor),0) AS amount FROM sales_returns WHERE invoice_id=?').get(invoiceId) as {amount:number};
      if(!Number.isSafeInteger(priorReturns.amount+amount)||priorReturns.amount+amount>invoice.total_minor)throw new ConflictException('Return exceeds issued gross balance');
      const customerCredit=Math.min(amount,Math.max(0,invoice.paid_minor-priorReturns.amount));
      const receivable=this.db.prepare('SELECT receivable_account_id FROM customers WHERE id=? AND company_id=?')
        .get(invoice.customer_id,companyId) as {receivable_account_id:string};
      const inventoryAccount=(this.db.prepare('SELECT inventory_account_id FROM warehouses WHERE id=? AND company_id=?')
        .get(invoice.warehouse_id,companyId) as {inventory_account_id:string}).inventory_account_id;
      const costCenterId=(this.db.prepare('SELECT cost_center_id FROM warehouses WHERE id=? AND company_id=?')
        .get(invoice.warehouse_id,companyId) as {cost_center_id:string|null}).cost_center_id??undefined;
      const journalLines:JournalLineInput[]=[];
      if(netAmount-shippingNet>0) journalLines.push({accountId:this.accounting.accountId(companyId,'sales_returns'),debitMinor:netAmount-shippingNet,description:`مردودات فاتورة ${invoiceId}`,costCenterId});
      if(shippingNet>0)journalLines.push({accountId:delivery!.revenue_account_id,debitMinor:shippingNet,description:`عكس إيراد توصيل ${invoiceId}`,costCenterId});
      for(const [accountId,value] of returnedTaxTotals) if(value>0) journalLines.push({accountId, debitMinor:value,description:`عكس ضريبة مخرجات مردود ${invoiceId}`,costCenterId});
      if(amount-customerCredit>0) journalLines.push({accountId:receivable.receivable_account_id,creditMinor:amount-customerCredit,description:`تخفيض ذمم العميل ${invoiceId}`,costCenterId});
      if(customerCredit>0) journalLines.push({accountId:this.accounting.accountId(companyId,'customer_credits'),creditMinor:customerCredit,description:`رصيد دائن للعميل ${invoiceId}`,costCenterId});
      if(cost>0) {
        journalLines.push({accountId:inventoryAccount,debitMinor:cost,description:`إعادة تكلفة المرتجع ${invoiceId}`,costCenterId});
        journalLines.push({accountId:this.accounting.accountId(companyId,'cogs'),creditMinor:cost,description:`عكس تكلفة المرتجع ${invoiceId}`,costCenterId});
      }
      const id=randomUUID(),period=new Date().toISOString().slice(0,7);
      const journal=this.accounting.postEntryInTransaction(companyId,actorId,{currency:invoice.currency,description:`إشعار دائن ${invoiceId}: ${input.reason.trim()}`,
        lines:journalLines},{type:'sales_return',id});
      const number=this.accounting.nextNumber(companyId,'invoice',period,'SR');
      this.db.prepare(`INSERT INTO sales_returns(id,company_id,warehouse_id,invoice_id,return_number,reason,amount_minor,cost_minor,
        customer_credit_minor,journal_entry_id,idempotency_key,request_hash,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id,companyId,invoice.warehouse_id,invoice.id,number,input.reason.trim(),amount,cost,customerCredit,journal.id,input.idempotencyKey,requestHash,actorId);
      const add=this.db.prepare(`INSERT INTO sales_return_lines(id,sales_return_id,invoice_line_id,variant_id,quantity,amount_minor,cost_minor)
        VALUES(?,?,?,?,?,?,?)`);
      for(const line of prepared) add.run(randomUUID(),id,line.invoiceLineId,line.variantId,line.quantity,line.amount,line.cost);
      for(const part of prepared.flatMap(line=>line.parts)) this.db.prepare(`INSERT INTO inventory_movements(id,company_id,warehouse_id,variant_id,
        movement_type,quantity_delta,unit_cost_minor,source_type,source_id,created_by,journal_entry_id)
        VALUES(?,?,?,?,'sales_return',?,?,'sales_return',?,?,?)`)
        .run(randomUUID(),companyId,invoice.warehouse_id,part.variantId,part.quantity,part.unitCost,
          `${id}:${part.variantId}:${part.invoiceLineId}`,actorId,journal.id);
      this.accounting.audit(actorId,'sales.return_posted','sales_return',id,{invoiceId,returnNumber:number,amountMinor:amount,costMinor:cost,customerCreditMinor:customerCredit});
      return {id,returnNumber:number,amountMinor:amount,costMinor:cost,customerCreditMinor:customerCredit,journalEntryId:journal.id,status:'posted'};
    });
  }
  private parts(variantId:string,quantity:number):StockPart[] {
    const row=this.db.prepare('SELECT item_kind FROM product_variants WHERE id=?').get(variantId) as {item_kind:string}|undefined;
    if (!row) throw new NotFoundException('Product variant not found');
    if (row.item_kind==='service') return [];
    if (row.item_kind==='stock') return [{variant_id:variantId,quantity}];
    const components=this.db.prepare('SELECT component_variant_id,quantity FROM bundle_components WHERE bundle_variant_id=? ORDER BY component_variant_id')
      .all(variantId) as {component_variant_id:string;quantity:number}[];
    if (!components.length) throw new ConflictException(`Bundle ${variantId} has no components`);
    return components.map(c=>({variant_id:c.component_variant_id,quantity:c.quantity*quantity}));
  }
  private transaction<T>(operation:()=>T):T {
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=operation();this.db.exec('COMMIT');return result;}
    catch(error){this.db.exec('ROLLBACK');throw error;}
  }
}
