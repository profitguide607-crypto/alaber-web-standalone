import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { InventoryService } from '../accounting/inventory.service';
import { DatabaseService } from '../database.service';
import { CreatePurchaseOrderDto, PurchaseOrderQueryDto, ReceivePurchaseOrderDto, ReturnPurchaseOrderDto, SupplierPaymentDto, SupplierStatementQueryDto } from './purchase-order.dto';

@Injectable()
export class PurchaseOrderService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService, private readonly inventory: InventoryService) {}
  private get db() { return this.store.database; }

  private assertCanReadOrders(userId: string, companyId: string) {
    const rows = this.db.prepare(`SELECT DISTINCT p.code FROM companies c
      JOIN user_company_access a ON a.company_id=c.id AND a.user_id=?
      JOIN users u ON u.id=a.user_id AND u.status='active'
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=c.id
      JOIN role_permissions rp ON rp.role_id=ur.role_id
      JOIN permissions p ON p.id=rp.permission_id
      WHERE c.id=? AND c.is_active=1 AND p.code IN ('purchasing:write','marketplace:approve')`)
      .all(userId, companyId) as {code:string}[];
    if (!rows.length) throw new ForbiddenException('Company access and purchasing read or approval permission required');
    return rows.some((row) => row.code === 'purchasing:write');
  }

  list(userId: string, companyId: string, query: PurchaseOrderQueryDto) {
    const canWrite = this.assertCanReadOrders(userId, companyId);
    const clauses = ['p.company_id=?']; const values: (string | number)[] = [companyId];
    if (!canWrite) clauses.push("p.status='pending_approval'");
    if (query.status) { clauses.push('p.status=?'); values.push(query.status); }
    const limit = Math.max(1, Math.min(100, query.limit ?? 50));
    return this.db.prepare(`SELECT p.*,s.display_name AS supplier_name FROM purchase_orders p JOIN marketplace_partners s ON s.id=p.supplier_partner_id
      WHERE ${clauses.join(' AND ')} ORDER BY p.created_at DESC LIMIT ?`).all(...values, limit);
  }

  detailForUser(userId: string, companyId: string, orderId: string) {
    const canWrite = this.assertCanReadOrders(userId, companyId);
    if (!canWrite && this.order(companyId, orderId).status !== 'pending_approval') {
      throw new NotFoundException('Purchase order not found');
    }
    return this.detail(companyId, orderId);
  }

  create(userId: string, companyId: string, input: CreatePurchaseOrderDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'purchasing:write');
    if (!/^[A-Z]{3}$/.test(input.currency) || input.lines.length === 0 || input.idempotencyKey.length < 16) throw new BadRequestException('Invalid purchase order contract');
    const supplier = this.db.prepare("SELECT id FROM marketplace_partners WHERE id=? AND company_id=? AND partner_type IN ('supplier','brand','marketplace_operator') AND approval_status='approved'").get(input.supplierPartnerId, companyId);
    if (!supplier) throw new ConflictException('Supplier must be approved in this company');
    const previous = this.db.prepare('SELECT * FROM purchase_orders WHERE company_id=? AND idempotency_key=?').get(companyId, input.idempotencyKey);
    if (previous) return previous;
    const lines = input.lines.map((line) => {
      if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || !Number.isSafeInteger(line.unitCostMinor) || line.unitCostMinor < 0) throw new BadRequestException('Invalid purchase line');
      const variant = this.db.prepare("SELECT id FROM product_variants WHERE id=? AND is_active=1 AND item_kind='stock'").get(line.variantId);
      if (!variant) throw new NotFoundException('Stock variant not found');
      if (line.listingId) {
        const listing = this.db.prepare('SELECT min_units,min_value_minor,currency,partner_id FROM marketplace_listings WHERE id=? AND company_id=? AND status=\'active\'').get(line.listingId, companyId) as {min_units:number|null;min_value_minor:number|null;currency:string|null;partner_id:string}|undefined;
        if (!listing || listing.partner_id !== input.supplierPartnerId || (listing.currency && listing.currency !== input.currency)) throw new ConflictException('Listing is not eligible for this supplier order');
        if (listing.min_units && line.quantity < listing.min_units) throw new ConflictException('Purchase line is below listing MOQ');
        if (listing.min_value_minor && line.quantity * line.unitCostMinor < listing.min_value_minor) throw new ConflictException('Purchase line is below listing minimum value');
      }
      return { ...line, lineTotal: line.quantity * line.unitCostMinor };
    });
    const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const id = randomUUID(); const orderNumber = `PO-${Date.now()}-${randomUUID().slice(0, 6).toUpperCase()}`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare(`INSERT INTO purchase_orders(id,company_id,supplier_partner_id,order_number,status,currency,subtotal_minor,requested_by,idempotency_key)
        VALUES(?,?,?,?,'draft',?,?,?,?)`).run(id, companyId, input.supplierPartnerId, orderNumber, input.currency, subtotal, userId, input.idempotencyKey);
      const add = this.db.prepare(`INSERT INTO purchase_order_lines(id,purchase_order_id,listing_id,variant_id,quantity,unit_cost_minor,line_total_minor,lot_policy_json)
        VALUES(?,?,?,?,?,?,?,?)`);
      for (const line of lines) add.run(randomUUID(), id, line.listingId ?? null, line.variantId, line.quantity, line.unitCostMinor, line.lineTotal, JSON.stringify(line.lotPolicy ? { policy: line.lotPolicy } : {}));
      this.accounting.audit(userId, 'purchase_order.created', 'purchase_order', id, { companyId, orderNumber, subtotalMinor: subtotal });
      this.db.exec('COMMIT'); return this.detail(companyId, id);
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  createManualInvoice(userId: string, companyId: string, input: CreatePurchaseOrderDto) {
    const result = this.create(userId, companyId, input) as Record<string, unknown>;
    this.accounting.audit(userId, 'purchase_invoice.manual_created', 'purchase_order', String(result.id), { companyId, documentType: 'manual_purchase_invoice' });
    return { ...result, documentType: 'manual_purchase_invoice' };
  }

  submit(userId: string, companyId: string, orderId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'purchasing:write');
    return this.transaction(() => {
      const order = this.order(companyId, orderId);
      if (order.status !== 'draft') throw new ConflictException('Only draft purchase orders can be submitted');
      const changed = this.db.prepare("UPDATE purchase_orders SET status='pending_approval',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND company_id=? AND status='draft'").run(orderId, companyId);
      if (!Number(changed.changes)) throw new ConflictException('Only draft purchase orders can be submitted');
      this.db.prepare(`INSERT INTO purchase_order_approvals(id,purchase_order_id,status,submitted_by) VALUES(?,?, 'submitted',?)`).run(randomUUID(), orderId, userId);
      this.accounting.audit(userId, 'purchase_order.submitted', 'purchase_order', orderId, { companyId });
      return this.detail(companyId, orderId);
    });
  }

  approve(userId: string, companyId: string, orderId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'marketplace:approve');
    return this.transaction(() => {
      const order = this.order(companyId, orderId);
      if (order.status !== 'pending_approval') throw new ConflictException('Purchase order is not awaiting approval');
      const approval = this.db.prepare("SELECT id FROM purchase_order_approvals WHERE purchase_order_id=? AND status IN ('submitted','under_review') ORDER BY submitted_at DESC LIMIT 1").get(orderId) as {id:string}|undefined;
      if (!approval) throw new ConflictException('Purchase approval request not found');
      const approvalUpdate = this.db.prepare("UPDATE purchase_order_approvals SET status='approved',reviewed_by=?,reviewed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND status IN ('submitted','under_review')").run(userId, approval.id);
      if (!Number(approvalUpdate.changes)) throw new ConflictException('Purchase approval request was already reviewed');
      const orderUpdate = this.db.prepare("UPDATE purchase_orders SET status='approved',approved_by=?,approval_reason='approved',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND company_id=? AND status='pending_approval'").run(userId, orderId, companyId);
      if (!Number(orderUpdate.changes)) throw new ConflictException('Purchase order is no longer awaiting approval');
      this.accounting.audit(userId, 'purchase_order.approved', 'purchase_order', orderId, { companyId });
      return this.detail(companyId, orderId);
    });
  }

  markOrdered(userId: string, companyId: string, orderId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'purchasing:write');
    const order = this.order(companyId, orderId);
    if (order.status !== 'approved') throw new ConflictException('Only approved purchase orders can be ordered');
    this.db.prepare("UPDATE purchase_orders SET status='ordered',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(orderId);
    return this.detail(companyId, orderId);
  }

  receive(userId: string, companyId: string, orderId: string, input: ReceivePurchaseOrderDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'purchasing:write');
    this.accounting.assertCompanyPermission(userId, companyId, 'inventory:write');
    const order = this.order(companyId, orderId);
    const receipt = this.inventory.receive(userId, companyId, input.warehouseId, { type: 'purchase', reference: input.reference, idempotencyKey: input.idempotencyKey, purchaseOrderId: orderId, lines: input.lines });
    return { purchaseOrder: this.detail(companyId, orderId), receipt };
  }

  returnGoods(userId: string, companyId: string, orderId: string, input: ReturnPurchaseOrderDto) {
    return this.inventory.returnPurchase(userId, companyId, orderId, input);
  }

  paySupplier(userId: string, companyId: string, orderId: string, input: SupplierPaymentDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'payments:write');
    if (input.reference.trim().length < 3 || input.reference.length > 200 || input.idempotencyKey.length < 16 || input.idempotencyKey.length > 128)
      throw new BadRequestException('Reference and a 16–128 character idempotency key are required');
    return this.transaction(() => {
      const previous = this.db.prepare(`SELECT p.id,p.amount_minor,p.payment_account_id,p.reference,a.purchase_order_id
        FROM supplier_payments p JOIN supplier_payment_allocations a ON a.payment_id=p.id
        WHERE p.company_id=? AND p.idempotency_key=?`)
        .get(companyId, input.idempotencyKey) as { id: string; amount_minor: number; payment_account_id: string; reference: string; purchase_order_id: string } | undefined;
      if (previous) {
        if (previous.amount_minor !== input.amountMinor || previous.payment_account_id !== input.paymentAccountId ||
            previous.reference !== input.reference.trim() || previous.purchase_order_id !== orderId)
          throw new ConflictException('Idempotency key reused with different payment details');
        return this.paymentResult(previous.id);
      }
      const order = this.db.prepare('SELECT id,supplier_partner_id,currency,status FROM purchase_orders WHERE id=? AND company_id=?')
        .get(orderId, companyId) as { id: string; supplier_partner_id: string; currency: string; status: string } | undefined;
      if (!order || !['received', 'partially_received'].includes(order.status)) throw new ConflictException('Only received purchase orders can be paid');
      const account = this.db.prepare(`SELECT id FROM accounts WHERE id=? AND company_id=? AND account_type='asset' AND is_posting=1 AND is_active=1`)
        .get(input.paymentAccountId, companyId) as { id: string } | undefined;
      if (!account) throw new BadRequestException('Payment account must be an active posting asset account in this company');
      const postedPayables = (this.db.prepare(`SELECT COALESCE(sum(jl.credit_minor-jl.debit_minor),0) AS n FROM journal_lines jl
        JOIN accounts a ON a.id=jl.account_id AND a.system_key='payables'
        WHERE jl.journal_entry_id IN (
          SELECT r.journal_entry_id FROM inventory_receipts r WHERE r.purchase_order_id=? AND r.receipt_type='purchase'
          UNION ALL SELECT pr.journal_entry_id FROM purchase_returns pr WHERE pr.purchase_order_id=?
        )`).get(orderId, orderId) as { n: number }).n;
      const paid = (this.db.prepare(`SELECT COALESCE(sum(a.amount_minor),0) AS n FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id=a.payment_id WHERE a.purchase_order_id=?`).get(orderId) as { n: number }).n;
      const due = postedPayables - paid;
      if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor < 1) throw new BadRequestException('Payment amount must be a positive integer');
      if (due <= 0) throw new ConflictException('Purchase order has no outstanding supplier balance');
      if (input.amountMinor > due) throw new ConflictException('Payment exceeds supplier balance');
      const journal = this.accounting.postEntryInTransaction(companyId, userId, { currency: order.currency, description: `دفعة مورد: ${input.reference.trim()}`,
        lines: [{ accountId: this.accounting.accountId(companyId, 'payables'), debitMinor: input.amountMinor }, { accountId: account.id, creditMinor: input.amountMinor }] },
        { type: 'supplier_payment', id: input.idempotencyKey });
      const id = randomUUID();
      const number = this.accounting.nextNumber(companyId, 'receipt', new Date().toISOString().slice(0, 7), 'SP');
      this.db.prepare(`INSERT INTO supplier_payments(id,company_id,supplier_partner_id,payment_number,reference,payment_account_id,currency,amount_minor,journal_entry_id,idempotency_key,paid_by)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(id, companyId, order.supplier_partner_id, number, input.reference.trim(), account.id, order.currency, input.amountMinor, journal.id, input.idempotencyKey, userId);
      this.db.prepare('INSERT INTO supplier_payment_allocations(id,payment_id,purchase_order_id,amount_minor) VALUES(?,?,?,?)')
        .run(randomUUID(), id, orderId, input.amountMinor);
      this.accounting.audit(userId, 'supplier_payment.created', 'supplier_payment', id, { companyId, purchaseOrderId: orderId, amountMinor: input.amountMinor, remainingMinor: due - input.amountMinor });
      return this.paymentResult(id);
    });
  }

  supplierStatement(userId: string, companyId: string, supplierId: string, query: SupplierStatementQueryDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'reports:read');
    const range = this.statementRange(query.from, query.to);
    const supplier = this.db.prepare(`SELECT id,display_name FROM marketplace_partners
      WHERE id=? AND company_id=? AND partner_type IN ('supplier','brand','marketplace_operator')`).get(supplierId, companyId) as
      { id: string; display_name: string } | undefined;
    if (!supplier) throw new NotFoundException('Supplier not found');
    const currency = query.currency?.trim().toUpperCase();
    if (currency && !/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Currency must be an ISO code');
    const docs = this.supplierDocuments(companyId, supplierId, currency);
    const cutoff = (date: string) => date >= range.from && date <= range.to;
    const openingDocs = docs.filter((doc) => doc.date < range.from);
    const periodDocs = docs.filter((doc) => cutoff(doc.date));
    const totals = (items: SupplierDocument[]) => items.reduce((sum, doc) => sum + (doc.kind === 'receipt' ? doc.amount : -doc.amount), 0);
    const openingBalance = totals(openingDocs);
    const currentBalance = totals([...openingDocs, ...periodDocs]);
    const lines: SupplierStatementLine[] = periodDocs.map((doc) => {
      const ledger = this.payablesAmount(doc.journalEntryId);
      const expected = doc.kind === 'receipt' ? doc.amount : -doc.amount;
      return { ...doc, ledgerAmountMinor: ledger, differenceMinor: ledger - expected, matched: ledger === expected };
    });
    const knownEntries = new Set(docs.map((doc) => doc.journalEntryId));
    const payables = this.accounting.accountId(companyId, 'payables');
    const orphanRows = this.db.prepare(`SELECT e.id,e.entry_number,e.occurred_at,e.description,
      COALESCE(sum(l.credit_minor-l.debit_minor),0) AS amount_minor
      FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id=e.id
      WHERE e.company_id=? AND e.status='posted' AND l.account_id=?
        AND date(e.occurred_at) BETWEEN ? AND ?
      GROUP BY e.id ORDER BY e.occurred_at,e.entry_number`).all(companyId, payables, range.from, range.to) as
      Array<{ id: string; entry_number: string; occurred_at: string; description: string; amount_minor: number }>;
    for (const row of orphanRows) if (!knownEntries.has(row.id)) {
      lines.push({ date: row.occurred_at.slice(0, 10), reference: row.entry_number, kind: 'unlinked_journal', amount: 0,
        currency: currency ?? this.currencyOfCompany(companyId), journalEntryId: row.id, ledgerAmountMinor: row.amount_minor,
        differenceMinor: row.amount_minor, matched: false, description: row.description });
    }
    lines.sort((a, b) => a.date.localeCompare(b.date) || a.reference.localeCompare(b.reference));
    const differences = lines.filter((line) => !line.matched);
    const receiptTotal = periodDocs.filter((doc) => doc.kind === 'receipt').reduce((sum, doc) => sum + doc.amount, 0);
    const returnTotal = periodDocs.filter((doc) => doc.kind === 'return').reduce((sum, doc) => sum + doc.amount, 0);
    const paymentTotal = periodDocs.filter((doc) => doc.kind === 'payment').reduce((sum, doc) => sum + doc.amount, 0);
    const ledgerBalance = this.payablesBalance(companyId, supplierId, range.to, currency);
    return { supplier, from: range.from, to: range.to, currency: currency ?? this.currencyOfCompany(companyId), openingBalanceMinor: openingBalance,
      currentBalanceMinor: currentBalance, ledgerBalanceMinor: ledgerBalance, balanceDifferenceMinor: ledgerBalance - currentBalance,
      totals: { receiptsMinor: receiptTotal, returnsMinor: returnTotal, paymentsMinor: paymentTotal }, lines, differences,
      reconciled: differences.length === 0 && ledgerBalance === currentBalance };
  }

  private supplierDocuments(companyId: string, supplierId: string, currency?: string): SupplierDocument[] {
    const receiptFilter = currency ? ' AND p.currency=?' : '';
    const returnFilter = currency ? ' AND r.currency=?' : '';
    const paymentFilter = currency ? ' AND p.currency=?' : '';
    const receipts = this.db.prepare(`SELECT r.journal_entry_id,r.receipt_number AS reference,date(r.created_at) AS date,p.currency,
      COALESCE(sum(l.received_quantity*l.received_unit_cost_minor),0) AS amount FROM inventory_receipts r
      JOIN purchase_receipt_lines l ON l.receipt_id=r.id JOIN purchase_orders p ON p.id=r.purchase_order_id
      WHERE r.company_id=? AND p.supplier_partner_id=? AND r.receipt_type='purchase'${receiptFilter}
      GROUP BY r.id`).all(companyId, supplierId, ...(currency ? [currency] : [])) as Array<Record<string, string | number>>;
    const returns = this.db.prepare(`SELECT r.journal_entry_id,r.return_number AS reference,date(r.created_at) AS date,r.currency,r.total_minor AS amount
      FROM purchase_returns r JOIN purchase_orders p ON p.id=r.purchase_order_id WHERE r.company_id=? AND p.supplier_partner_id=?${returnFilter}`).all(companyId, supplierId, ...(currency ? [currency] : [])) as Array<Record<string, string | number>>;
    const payments = this.db.prepare(`SELECT p.journal_entry_id,p.payment_number AS reference,date(p.created_at) AS date,p.currency,p.amount_minor AS amount
      FROM supplier_payments p WHERE p.company_id=? AND p.supplier_partner_id=?${paymentFilter}`).all(companyId, supplierId, ...(currency ? [currency] : [])) as Array<Record<string, string | number>>;
    return [...receipts.map((row) => this.document(row, 'receipt')), ...returns.map((row) => this.document(row, 'return')), ...payments.map((row) => this.document(row, 'payment'))];
  }

  private document(row: Record<string, string | number>, kind: SupplierDocument['kind']): SupplierDocument {
    return { journalEntryId: String(row.journal_entry_id), reference: String(row.reference), date: String(row.date), currency: String(row.currency), amount: Number(row.amount), kind, description: `${kind}:${String(row.reference)}` };
  }

  private payablesAmount(journalEntryId: string) {
    const row = this.db.prepare(`SELECT COALESCE(sum(l.credit_minor-l.debit_minor),0) AS amount FROM journal_lines l
      JOIN accounts a ON a.id=l.account_id WHERE l.journal_entry_id=? AND a.system_key='payables'`).get(journalEntryId) as { amount: number };
    return row.amount;
  }

  private payablesBalance(companyId: string, supplierId: string, to: string, currency?: string) {
    const docs = this.supplierDocuments(companyId, supplierId, currency).filter((doc) => doc.date <= to);
    return docs.reduce((sum, doc) => sum + this.payablesAmount(doc.journalEntryId), 0);
  }

  private currencyOfCompany(companyId: string) { return (this.db.prepare('SELECT functional_currency FROM companies WHERE id=?').get(companyId) as { functional_currency: string }).functional_currency; }
  private statementRange(from: string, to: string) {
    const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
    if (!valid(from) || !valid(to) || from > to) throw new BadRequestException('Valid ISO date range is required');
    return { from, to };
  }

  private paymentResult(id: string) {
    const payment = this.db.prepare('SELECT * FROM supplier_payments WHERE id=?').get(id) as Record<string, unknown>;
    const allocation = this.db.prepare('SELECT purchase_order_id,amount_minor FROM supplier_payment_allocations WHERE payment_id=?').get(id) as { purchase_order_id: string; amount_minor: number };
    return { ...payment, purchaseOrderId: allocation.purchase_order_id, allocatedMinor: allocation.amount_minor };
  }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = operation(); this.db.exec('COMMIT'); return result; } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private order(companyId: string, id: string) {
    const result = this.db.prepare('SELECT * FROM purchase_orders WHERE id=? AND company_id=?').get(id, companyId) as { id:string;status:string;currency:string }|undefined;
    if (!result) throw new NotFoundException('Purchase order not found');
    return result;
  }
  detail(companyId: string, id: string) {
    const order = this.db.prepare(`SELECT p.*,s.display_name AS supplier_name FROM purchase_orders p JOIN marketplace_partners s ON s.id=p.supplier_partner_id WHERE p.id=? AND p.company_id=?`).get(id, companyId);
    if (!order) throw new NotFoundException('Purchase order not found');
    return { ...order, lines: this.db.prepare('SELECT * FROM purchase_order_lines WHERE purchase_order_id=? ORDER BY rowid').all(id), receipts: this.db.prepare(`SELECT r.receipt_number,r.reference,prl.variant_id,prl.received_quantity,prl.ordered_unit_cost_minor,prl.received_unit_cost_minor,prl.price_variance_minor,prl.quantity_variance,prl.created_at
      FROM purchase_receipt_lines prl JOIN inventory_receipts r ON r.id=prl.receipt_id WHERE prl.purchase_order_id=? ORDER BY prl.created_at`).all(id), approvals: this.db.prepare('SELECT * FROM purchase_order_approvals WHERE purchase_order_id=? ORDER BY submitted_at DESC').all(id) };
  }
}

type SupplierDocument = { journalEntryId: string; reference: string; date: string; currency: string; amount: number; kind: 'receipt' | 'return' | 'payment' | 'unlinked_journal'; description: string };
type SupplierStatementLine = SupplierDocument & { ledgerAmountMinor: number; differenceMinor: number; matched: boolean };
