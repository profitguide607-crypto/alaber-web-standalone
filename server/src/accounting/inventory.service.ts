import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AccountingService, JournalLineInput } from './accounting.service';
import { DatabaseService } from '../database.service';
import { TaxPolicyService } from './tax-policy.service';

type StockLine={variantId:string;quantity:number;unitCostMinor?:number;lotNumber?:string;expiresAt?:string};
@Injectable()
export class InventoryService {
  private readonly tax:TaxPolicyService;
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService,tax?:TaxPolicyService){this.tax=tax??new TaxPolicyService(store,accounting);}
  private get db(){return this.store.database;}
  receive(userId:string,companyId:string,warehouseId:string,input:{type:'opening'|'purchase';reference:string;lines:StockLine[];idempotencyKey:string;purchaseOrderId?:string}) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    this.validate(input.lines,input.reference,input.idempotencyKey);
    if(!['opening','purchase'].includes(input.type)) throw new BadRequestException('Unsupported receipt type');
    const lines=[...input.lines].sort((a,b)=>a.variantId.localeCompare(b.variantId));
    const hash=createHash('sha256').update(JSON.stringify({type:input.type,purchaseOrderId:input.purchaseOrderId??null,warehouseId,reference:input.reference.trim(),lines})).digest('hex');
    return this.transaction(()=>{
      const old=this.db.prepare(`SELECT request_hash,result_json FROM inventory_idempotency WHERE company_id=? AND idempotency_key=?`)
        .get(companyId,input.idempotencyKey) as {request_hash:string;result_json:string}|undefined;
      if(old) {
        if(old.request_hash!==hash) throw new ConflictException('Idempotency key reused with different inventory details');
        return JSON.parse(old.result_json) as unknown;
      }
      const currency=this.functionalCurrency(companyId),warehouse=this.warehouse(companyId,warehouseId);
      this.accounting.assertWarehouseCostCenterAccess(userId,companyId,warehouseId);
      if(input.purchaseOrderId) this.validatePurchaseOrder(companyId,input.purchaseOrderId,warehouseId,lines);
      const prepared=this.prepareLines(companyId,warehouseId,lines,true);
      const total=prepared.reduce((sum,l)=>sum+l.quantity*l.unitCost,0);
      if(!Number.isSafeInteger(total)||total<=0) throw new BadRequestException('Receipt valuation must be positive and within integer limits');
      const purchaseTax=input.type==='purchase'?this.tax.calculate(companyId,'purchases',new Date().toISOString().slice(0,10),prepared.map((line,index)=>({key:`${index}:${line.variantId}`,baseMinor:line.quantity*line.unitCost}))):{enabled:false,revision:0,netMinor:total,taxMinor:0,grossMinor:total,lines:[]};
      const inventoryAccount=warehouse.inventory_account_id;
      const offset=this.accounting.accountId(companyId,input.type==='opening'?'opening_balance':'payables');
      const journalLines:JournalLineInput[]=[{accountId:inventoryAccount,debitMinor:total,costCenterId:warehouse.cost_center_id??undefined}];
      if(purchaseTax.taxMinor>0){const inputTotals=new Map<string,number>();for(const line of purchaseTax.lines) if(line.taxMinor>0) inputTotals.set(line.accountId,(inputTotals.get(line.accountId)??0)+line.taxMinor);for(const [accountId,amount] of inputTotals) journalLines.push({accountId,debitMinor:amount,description:'ضريبة مدخلات مشتريات',costCenterId:warehouse.cost_center_id??undefined});}
      journalLines.push({accountId:offset,creditMinor:purchaseTax.grossMinor, costCenterId:warehouse.cost_center_id??undefined});
      const journal=this.accounting.postEntryInTransaction(companyId,userId,{currency,description:`${input.type==='opening'?'رصيد افتتاحي':'استلام مشتريات'}: ${input.reference.trim()}`,
        lines:journalLines},{type:'inventory_receipt',id:input.idempotencyKey});
      const id=randomUUID(),number=this.accounting.nextNumber(companyId,'stock',new Date().toISOString().slice(0,7),'GR');
      this.db.prepare(`INSERT INTO inventory_receipts(id,company_id,warehouse_id,receipt_number,receipt_type,reference,journal_entry_id,created_by,purchase_order_id,net_total_minor,tax_total_minor,gross_total_minor)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,companyId,warehouseId,number,input.type,input.reference.trim(),journal.id,userId,input.purchaseOrderId??null,total,purchaseTax.taxMinor,purchaseTax.grossMinor);
      const response={id,receiptNumber:number,type:input.type,companyId,warehouseId,currency,totalMinor:purchaseTax.grossMinor,netMinor:total,taxMinor:purchaseTax.taxMinor,lines:prepared.map(l=>({variantId:l.variantId,quantity:l.quantity,unitCostMinor:l.unitCost}))};
      this.writeMovements(userId,id,companyId,warehouseId,prepared,input.type==='opening'?'opening':'receipt',journal.id);
      if(input.purchaseOrderId) {
        const addLot=this.db.prepare(`INSERT INTO marketplace_lots(id,company_id,variant_id,lot_number,expires_at,quantity,status)
          VALUES(?,?,?,?,?,?,'active') ON CONFLICT(company_id,variant_id,lot_number) DO UPDATE SET quantity=quantity+excluded.quantity,expires_at=COALESCE(excluded.expires_at,marketplace_lots.expires_at)`);
        for(const line of lines) {
          const receivedCost=line.unitCostMinor??0;
          if(line.lotNumber) addLot.run(randomUUID(),companyId,line.variantId,line.lotNumber.trim(),line.expiresAt??null,line.quantity);
          const orderLine=this.db.prepare('SELECT id,quantity,received_quantity,unit_cost_minor FROM purchase_order_lines WHERE purchase_order_id=? AND variant_id=?')
            .get(input.purchaseOrderId,line.variantId) as {id:string;quantity:number;received_quantity:number;unit_cost_minor:number};
          this.db.prepare('UPDATE purchase_order_lines SET received_quantity=received_quantity+? WHERE purchase_order_id=? AND variant_id=?')
            .run(line.quantity,input.purchaseOrderId,line.variantId);
          this.db.prepare(`INSERT INTO purchase_receipt_lines(id,receipt_id,purchase_order_id,purchase_order_line_id,variant_id,ordered_quantity,received_quantity,ordered_unit_cost_minor,received_unit_cost_minor,price_variance_minor,quantity_variance)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(randomUUID(),id,input.purchaseOrderId,orderLine.id,line.variantId,orderLine.quantity,line.quantity,orderLine.unit_cost_minor,receivedCost,
            (receivedCost-orderLine.unit_cost_minor)*line.quantity,orderLine.received_quantity+line.quantity-orderLine.quantity);
        }
        const remaining=(this.db.prepare('SELECT COALESCE(sum(quantity-received_quantity),0) AS n FROM purchase_order_lines WHERE purchase_order_id=?').get(input.purchaseOrderId) as {n:number}).n;
        this.db.prepare("UPDATE purchase_orders SET status=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
          .run(remaining===0?'received':'partially_received',input.purchaseOrderId);
      }
      this.accounting.audit(userId,'inventory.received','inventory_receipt',id,{receiptNumber:number,type:input.type,totalMinor:total,currency});
      this.db.prepare('INSERT INTO inventory_idempotency(company_id,idempotency_key,request_hash,result_json) VALUES(?,?,?,?)')
        .run(companyId,input.idempotencyKey,hash,JSON.stringify(response));
      return response;
    });
  }
  returnPurchase(userId:string,companyId:string,purchaseOrderId:string,input:{warehouseId:string;reference:string;lines:Array<{variantId:string;quantity:number}>;idempotencyKey:string}) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    this.validate(input.lines,input.reference,input.idempotencyKey);
    const totals=new Map<string,number>();
    for (const line of input.lines) {
      const quantity=(totals.get(line.variantId)??0)+line.quantity;
      if (!Number.isSafeInteger(quantity)) throw new BadRequestException('Return quantity exceeds safe integer limits');
      totals.set(line.variantId, quantity);
    }
    const lines=[...totals.entries()].map(([variantId,quantity])=>({variantId,quantity})).sort((a,b)=>a.variantId.localeCompare(b.variantId));
    const hash=createHash('sha256').update(JSON.stringify({purchaseOrderId,warehouseId:input.warehouseId.trim(),reference:input.reference.trim(),lines})).digest('hex');
    return this.transaction(()=>{
      const old=this.db.prepare('SELECT request_hash,result_json FROM inventory_idempotency WHERE company_id=? AND idempotency_key=?').get(companyId,input.idempotencyKey) as {request_hash:string;result_json:string}|undefined;
      if(old){if(old.request_hash!==hash) throw new ConflictException('Idempotency key reused with different return details');return JSON.parse(old.result_json) as unknown;}
      const order=this.db.prepare('SELECT currency,status FROM purchase_orders WHERE id=? AND company_id=?').get(purchaseOrderId,companyId) as {currency:string;status:string}|undefined;
      if(!order||!['received','partially_received'].includes(order.status)) throw new ConflictException('Only received purchase orders can be returned');
      const warehouse=this.warehouse(companyId,input.warehouseId); this.accounting.assertWarehouseCostCenterAccess(userId,companyId,input.warehouseId);
      const prepared=lines.map(line=>{
        const orderLine=this.db.prepare('SELECT id,quantity,received_quantity FROM purchase_order_lines WHERE purchase_order_id=? AND variant_id=?').get(purchaseOrderId,line.variantId) as {id:string;quantity:number;received_quantity:number}|undefined;
        if(!orderLine) throw new NotFoundException('Purchase order line not found');
        const returned=(this.db.prepare('SELECT COALESCE(sum(quantity),0) AS n FROM purchase_return_lines WHERE purchase_order_line_id=?').get(orderLine.id) as {n:number}).n;
        if(line.quantity>orderLine.received_quantity-returned) throw new ConflictException('Return quantity exceeds received quantity');
        const stock=this.db.prepare('SELECT on_hand,reserved,average_cost_minor FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=?').get(companyId,input.warehouseId,line.variantId) as {on_hand:number;reserved:number;average_cost_minor:number|null}|undefined;
        if(!stock||stock.on_hand-stock.reserved<line.quantity||stock.average_cost_minor===null) throw new ConflictException('Return exceeds available stock or has no valuation');
        return { ...line,orderLineId:orderLine.id,unitCost:stock.average_cost_minor,total:line.quantity*stock.average_cost_minor };
      });
      const total=prepared.reduce((sum,line)=>sum+line.total,0); if(!total) throw new BadRequestException('Return valuation must be positive');
      const journal=this.accounting.postEntryInTransaction(companyId,userId,{currency:order.currency,description:`مرتجع مشتريات: ${input.reference.trim()}`,lines:[{accountId:this.accounting.accountId(companyId,'payables'),debitMinor:total,costCenterId:warehouse.cost_center_id??undefined},{accountId:warehouse.inventory_account_id,creditMinor:total,costCenterId:warehouse.cost_center_id??undefined}]},{type:'purchase_return',id:input.idempotencyKey});
      const receiptId=randomUUID(),receiptNumber=this.accounting.nextNumber(companyId,'stock',new Date().toISOString().slice(0,7),'RET');
      this.db.prepare(`INSERT INTO inventory_receipts(id,company_id,warehouse_id,receipt_number,receipt_type,reference,journal_entry_id,created_by,purchase_order_id) VALUES(?,?,?,?,?,?,?,?,?)`).run(receiptId,companyId,input.warehouseId,receiptNumber,'adjustment',input.reference.trim(),journal.id,userId,purchaseOrderId);
      this.writeMovements(userId,receiptId,companyId,input.warehouseId,prepared,'adjustment_out',journal.id);
      const returnId=randomUUID(); this.db.prepare(`INSERT INTO purchase_returns(id,company_id,purchase_order_id,warehouse_id,return_number,reference,total_minor,currency,inventory_receipt_id,journal_entry_id,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(returnId,companyId,purchaseOrderId,input.warehouseId,receiptNumber,input.reference.trim(),total,order.currency,receiptId,journal.id,userId);
      const add=this.db.prepare('INSERT INTO purchase_return_lines(id,return_id,purchase_order_line_id,variant_id,quantity,unit_cost_minor,total_minor) VALUES(?,?,?,?,?,?,?)'); for(const line of prepared) add.run(randomUUID(),returnId,line.orderLineId,line.variantId,line.quantity,line.unitCost,line.total);
      const response={id:returnId,returnNumber:receiptNumber,purchaseOrderId,warehouseId:input.warehouseId,totalMinor:total,currency:order.currency,lines:prepared.map(line=>({variantId:line.variantId,quantity:line.quantity,unitCostMinor:line.unitCost}))};
      this.accounting.audit(userId,'purchase_return.created','purchase_return',returnId,{companyId,totalMinor:total,currency:order.currency});
      this.db.prepare('INSERT INTO inventory_idempotency(company_id,idempotency_key,request_hash,result_json) VALUES(?,?,?,?)').run(companyId,input.idempotencyKey,hash,JSON.stringify(response)); return response;
    });
  }
  adjust(userId:string,companyId:string,warehouseId:string,input:{direction:'increase'|'decrease';reference:string;variantId:string;quantity:number;unitCostMinor?:number;idempotencyKey:string}) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    this.validate([{variantId:input.variantId,quantity:input.quantity,unitCostMinor:input.unitCostMinor}],input.reference,input.idempotencyKey);
    const hash=createHash('sha256').update(JSON.stringify({...input,warehouseId})).digest('hex');
    return this.transaction(()=>{
      const old=this.db.prepare(`SELECT request_hash,result_json FROM inventory_idempotency WHERE company_id=? AND idempotency_key=?`)
        .get(companyId,input.idempotencyKey) as {request_hash:string;result_json:string}|undefined;
      if(old) { if(old.request_hash!==hash) throw new ConflictException('Idempotency key reused with different adjustment'); return JSON.parse(old.result_json) as unknown; }
      const currency=this.functionalCurrency(companyId),warehouse=this.warehouse(companyId,warehouseId);
      this.accounting.assertWarehouseCostCenterAccess(userId,companyId,warehouseId);
      const line=this.prepareLines(companyId,warehouseId,[{variantId:input.variantId,quantity:input.quantity,
        unitCostMinor:input.direction==='increase'?input.unitCostMinor:undefined}],input.direction==='increase')[0];
      const value=line.quantity*line.unitCost;
      if(!Number.isSafeInteger(value)||value<=0) throw new BadRequestException('Adjustment cost must be positive');
      const stock=this.db.prepare(`SELECT on_hand,reserved FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=?`)
        .get(companyId,warehouseId,line.variantId) as {on_hand:number;reserved:number}|undefined;
      if(input.direction==='decrease'&&(!stock||stock.on_hand-stock.reserved<line.quantity)) throw new ConflictException('Adjustment would make stock negative or consume reserved stock');
      const receiptType='adjustment',movementType=input.direction==='increase'?'adjustment_in':'adjustment_out';
      const adjustment=this.accounting.accountId(companyId,'inventory_adjustments');
      const inventory=warehouse.inventory_account_id;
      const journal=this.accounting.postEntryInTransaction(companyId,userId,{currency,description:`تسوية مخزون: ${input.reference.trim()}`,
        lines:input.direction==='increase'?[{accountId:inventory,debitMinor:value,costCenterId:warehouse.cost_center_id??undefined},
          {accountId:adjustment,creditMinor:value,costCenterId:warehouse.cost_center_id??undefined}]
          :[{accountId:adjustment,debitMinor:value,costCenterId:warehouse.cost_center_id??undefined},
            {accountId:inventory,creditMinor:value,costCenterId:warehouse.cost_center_id??undefined}]},{type:'inventory_adjustment',id:input.idempotencyKey});
      this.ensureBalance(companyId,warehouseId,line.variantId);
      const id=randomUUID(),number=this.accounting.nextNumber(companyId,'stock',new Date().toISOString().slice(0,7),'ADJ');
      this.db.prepare(`INSERT INTO inventory_receipts(id,company_id,warehouse_id,receipt_number,receipt_type,reference,journal_entry_id,created_by)
        VALUES(?,?,?,?,'adjustment',?,?,?)`).run(id,companyId,warehouseId,number,input.reference.trim(),journal.id,userId);
      this.writeMovements(userId,id,companyId,warehouseId,[line],movementType,journal.id);
      const response={id,receiptNumber:number,type:'adjustment',direction:input.direction,variantId:line.variantId,quantity:line.quantity,unitCostMinor:line.unitCost,totalMinor:value,currency};
      this.accounting.audit(userId,'inventory.adjusted','inventory_receipt',id,response);
      this.db.prepare('INSERT INTO inventory_idempotency(company_id,idempotency_key,request_hash,result_json) VALUES(?,?,?,?)')
        .run(companyId,input.idempotencyKey,hash,JSON.stringify(response)); return response;
    });
  }
  valuation(userId:string,companyId:string) {
    this.accounting.assertCompanyPermission(userId,companyId,'reports:read');
    return this.db.prepare(`SELECT w.id AS warehouse_id,w.code AS warehouse_code,w.name_ar AS warehouse_name,
      count(*) AS stocked_variants,sum(b.on_hand) AS units,sum(b.on_hand*b.average_cost_minor) AS value_minor
      FROM inventory_balances b JOIN warehouses w ON w.id=b.warehouse_id AND w.company_id=b.company_id
      WHERE b.company_id=? AND b.on_hand>0 GROUP BY w.id ORDER BY w.code`).all(companyId);
  }
  storefrontWarehouses(companyId:string) {
    return this.db.prepare(`SELECT id,code,name_ar,name_en FROM warehouses
      WHERE company_id=? AND is_active=1 AND storefront_enabled=1 ORDER BY is_default DESC,code`).all(companyId);
  }
  warehouses(userId:string,companyId:string) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    return this.db.prepare(`SELECT id,code,name_ar,name_en,inventory_account_id,is_default,storefront_enabled,is_active
      FROM warehouses WHERE company_id=? ORDER BY code`).all(companyId);
  }
  createWarehouse(userId:string,companyId:string,input:{code:string;nameAr:string;nameEn:string;storefrontEnabled:boolean}) {
    this.accounting.assertCompanyPermission(userId,companyId,'companies:manage');
    if(!/^[A-Z0-9_-]{2,20}$/.test(input.code)||input.nameAr.trim().length<2||input.nameAr.length>120
      ||input.nameEn.trim().length<2||input.nameEn.length>120) throw new BadRequestException('Invalid warehouse code or names');
    return this.transaction(()=>{
      if(this.db.prepare('SELECT 1 FROM warehouses WHERE company_id=? AND code=?').get(companyId,input.code))
        throw new ConflictException('Warehouse code already exists in this company');
      const parent=this.db.prepare("SELECT id FROM accounts WHERE company_id=? AND system_key='inventory'").get(companyId) as {id:string}|undefined;
      if(!parent) throw new NotFoundException('Company inventory control account not found');
      const current=this.db.prepare(`SELECT code FROM accounts WHERE company_id=? AND parent_account_id=? AND code GLOB '13[0-9][0-9]'
        ORDER BY code DESC LIMIT 1`).get(companyId,parent.id) as {code:string}|undefined;
      const code=String((Number(current?.code??'1300')+1));
      if(Number(code)>1399) throw new ConflictException('Warehouse inventory account code range is full');
      const id=`warehouse-${randomUUID()}`,accountId=`${companyId}:${id}`;
      this.db.prepare(`INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
        VALUES(?,?,?,?,?,'asset','debit',?,?,1)`).run(accountId,companyId,code,`مخزون ${input.nameAr.trim()}`,`${input.nameEn.trim()} inventory`,parent.id,`warehouse:${id}`);
      this.db.prepare(`INSERT INTO warehouses(id,company_id,code,name_ar,name_en,inventory_account_id,storefront_enabled)
        VALUES(?,?,?,?,?,?,?)`).run(id,companyId,input.code,input.nameAr.trim(),input.nameEn.trim(),accountId,input.storefrontEnabled?1:0);
      this.accounting.audit(userId,'inventory.warehouse_created','warehouse',id,{companyId,code:input.code});
      return {id,companyId,code:input.code,nameAr:input.nameAr.trim(),nameEn:input.nameEn.trim(),inventoryAccountId:accountId};
    });
  }
  stockVariants(userId:string,companyId:string,search='') {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    const term=search.trim().slice(0,80);
    return this.db.prepare(`SELECT v.id AS variant_id,v.sku AS variant_sku,v.name AS variant_name,
      p.sku AS product_sku,p.name_ar AS product_name_ar,p.name_en AS product_name_en,p.status AS product_status
      FROM product_variants v JOIN products p ON p.id=v.product_id
      WHERE v.is_active=1 AND v.item_kind='stock' AND (?='' OR v.sku LIKE ? OR p.sku LIKE ? OR p.name_ar LIKE ? OR p.name_en LIKE ?)
      ORDER BY p.name_ar,v.sku LIMIT 100`).all(term,...(term?Array(4).fill(`%${term}%`):['','','',''])) as Record<string,unknown>[];
  }
  movementHistory(userId:string,companyId:string,warehouseId:string,limit=100) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    this.assertWarehouseInCompany(companyId,warehouseId);
    this.accounting.assertWarehouseCostCenterAccess(userId,companyId,warehouseId);
    const size=Number.isInteger(limit)?Math.max(1,Math.min(200,limit)):100;
    return this.db.prepare(`SELECT m.id,m.movement_type,m.quantity_delta,m.unit_cost_minor,m.source_type,m.source_id,
      m.created_at,m.variant_id,v.sku AS variant_sku,v.name AS variant_name,p.name_ar AS product_name_ar,
      p.name_en AS product_name_en,r.receipt_number,r.receipt_type,r.reference,r.journal_entry_id,
      j.entry_number,u.display_name AS actor_name,c.functional_currency AS currency
      FROM inventory_movements m JOIN product_variants v ON v.id=m.variant_id JOIN products p ON p.id=v.product_id
      JOIN companies c ON c.id=m.company_id LEFT JOIN inventory_receipts r ON r.id=m.receipt_id
      LEFT JOIN journal_entries j ON j.id=m.journal_entry_id LEFT JOIN users u ON u.id=m.created_by
      WHERE m.company_id=? AND m.warehouse_id=? ORDER BY m.created_at DESC,m.id DESC LIMIT ?`).all(companyId,warehouseId,size);
  }
  auditTrail(userId:string,companyId:string,warehouseId:string,limit=100) {
    this.accounting.assertCompanyPermission(userId,companyId,'inventory:write');
    this.assertWarehouseInCompany(companyId,warehouseId);
    this.accounting.assertWarehouseCostCenterAccess(userId,companyId,warehouseId);
    const size=Number.isInteger(limit)?Math.max(1,Math.min(200,limit)):100;
    return this.db.prepare(`SELECT a.id,a.action,a.entity_type,a.entity_id,a.metadata_json,a.created_at,
      a.actor_user_id,u.display_name AS actor_name,r.receipt_number,r.receipt_type,r.reference
      FROM audit_log a LEFT JOIN inventory_receipts r ON a.entity_type='inventory_receipt' AND r.id=a.entity_id
      LEFT JOIN users u ON u.id=a.actor_user_id
      WHERE (r.company_id=? AND r.warehouse_id=? AND a.action IN ('inventory.received','inventory.adjusted'))
        OR (a.action='inventory.warehouse_created' AND a.entity_type='warehouse' AND a.entity_id=?
          AND EXISTS(SELECT 1 FROM warehouses w WHERE w.id=a.entity_id AND w.company_id=?))
      ORDER BY a.created_at DESC,a.id DESC LIMIT ?`).all(companyId,warehouseId,warehouseId,companyId,size);
  }
  private assertWarehouseInCompany(companyId:string,warehouseId:string){
    if(!this.db.prepare('SELECT 1 FROM warehouses WHERE id=? AND company_id=?').get(warehouseId,companyId))
      throw new NotFoundException('Warehouse not found in company');
  }
  private validatePurchaseOrder(companyId:string,purchaseOrderId:string,warehouseId:string,lines:StockLine[]) {
    const order=this.db.prepare('SELECT status FROM purchase_orders WHERE id=? AND company_id=?').get(purchaseOrderId,companyId) as {status:string}|undefined;
    if(!order||!['approved','ordered','partially_received'].includes(order.status)) throw new ConflictException('Purchase order is not receivable');
    for(const line of lines) {
      const row=this.db.prepare('SELECT quantity,received_quantity FROM purchase_order_lines WHERE purchase_order_id=? AND variant_id=?').get(purchaseOrderId,line.variantId) as {quantity:number;received_quantity:number}|undefined;
      if(!row||row.received_quantity+line.quantity>row.quantity) throw new ConflictException('Receipt exceeds purchase order quantity');
      if(line.expiresAt&&Number.isNaN(new Date(line.expiresAt).getTime())) throw new BadRequestException('Invalid lot expiry date');
    }
    this.assertWarehouseInCompany(companyId,warehouseId);
  }
  private prepareLines(companyId:string,warehouseId:string,lines:StockLine[],requireCost:boolean) {
    const seen=new Set<string>();
    return lines.map(line=>{
      if(seen.has(line.variantId)) throw new BadRequestException('Duplicate variant lines must be combined'); seen.add(line.variantId);
      const variant=this.db.prepare('SELECT item_kind FROM product_variants WHERE id=? AND is_active=1').get(line.variantId) as {item_kind:string}|undefined;
      if(!variant||variant.item_kind!=='stock') throw new BadRequestException('Only active stock variants can receive inventory');
      const cost=line.unitCostMinor;
      if(requireCost&&(!Number.isSafeInteger(cost)||!cost||cost<1)) throw new BadRequestException('Positive unit cost is required for inventory receipt');
      const value=this.db.prepare('SELECT on_hand,average_cost_minor FROM inventory_balances WHERE company_id=? AND warehouse_id=? AND variant_id=?')
        .get(companyId,warehouseId,line.variantId) as {on_hand:number;average_cost_minor:number|null}|undefined;
      const unitCost=cost??value?.average_cost_minor;
      if(!Number.isSafeInteger(unitCost)||unitCost===null||unitCost===undefined||unitCost<0) throw new ConflictException('Stock has no reliable valuation; provide a unit cost');
      return {variantId:line.variantId,quantity:line.quantity,unitCost};
    });
  }
  private writeMovements(actor:string,receiptId:string,companyId:string,warehouseId:string,lines:{variantId:string;quantity:number;unitCost:number}[],type:string,journalId:string) {
    for(const line of lines) {
      this.ensureBalance(companyId,warehouseId,line.variantId);
      const delta=type==='adjustment_out'?-line.quantity:line.quantity;
      this.db.prepare(`INSERT INTO inventory_movements(id,company_id,warehouse_id,variant_id,movement_type,quantity_delta,unit_cost_minor,
        source_type,source_id,created_by,journal_entry_id,receipt_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(randomUUID(),companyId,warehouseId,line.variantId,type,delta,line.unitCost,'inventory_receipt',`${receiptId}:${line.variantId}`,actor,journalId,receiptId);
    }
  }
  private ensureBalance(companyId:string,warehouseId:string,variantId:string) {
    this.db.prepare(`INSERT INTO inventory_balances(company_id,warehouse_id,variant_id,on_hand,reserved,average_cost_minor)
      VALUES(?,?,?,0,0,NULL) ON CONFLICT(warehouse_id,variant_id) DO NOTHING`).run(companyId,warehouseId,variantId);
  }
  private functionalCurrency(companyId:string) {
    const row=this.db.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(companyId) as {functional_currency:string|null}|undefined;
    if(!row) throw new NotFoundException('Company not found'); if(!row.functional_currency) throw new ConflictException('Configure company functional currency first');
    return row.functional_currency;
  }
  private warehouse(companyId:string,warehouseId:string) {
    const row=this.db.prepare(`SELECT id,inventory_account_id,cost_center_id FROM warehouses WHERE id=? AND company_id=? AND is_active=1`).get(warehouseId,companyId) as
      {id:string;inventory_account_id:string;cost_center_id:string|null}|undefined;
    if(!row) throw new NotFoundException('Warehouse not found in company'); return row;
  }
  private validate(lines:StockLine[],reference:string,key:string) {
    if(!Array.isArray(lines)||!lines.length||lines.length>200) throw new BadRequestException('1–200 stock lines are required');
    if(reference.trim().length<3||reference.length>200) throw new BadRequestException('A stock document reference is required');
    if(key.length<16||key.length>128) throw new BadRequestException('Idempotency-Key header (16–128 characters) is required');
    for(const line of lines) if(!line.variantId||line.variantId.length>80||!Number.isInteger(line.quantity)||line.quantity<1||line.quantity>100000)
      throw new BadRequestException('Invalid stock variant or quantity');
  }
  private transaction<T>(operation:()=>T):T { this.db.exec('BEGIN IMMEDIATE'); try{const result=operation();this.db.exec('COMMIT');return result;}catch(error){this.db.exec('ROLLBACK');throw error;} }
}
