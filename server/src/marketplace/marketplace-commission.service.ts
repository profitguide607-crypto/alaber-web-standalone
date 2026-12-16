import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { CommissionQueryDto, CreateCommissionRuleDto } from './marketplace-commission.dto';

type Rule = { id: string; company_id: string; partner_id: string | null; commission_type: string; basis: string; rate_bps: number | null; fixed_amount_minor: number | null; minimum_amount_minor: number | null; currency: string; eligibility_json: string; status: string };
type CommissionItem = { ruleId: string; partnerId: string | null; basisMinor: number; commissionMinor: number; currency: string };

@Injectable()
export class MarketplaceCommissionService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.store.database; }

  list(userId: string, companyId: string, query: CommissionQueryDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'commissions:manage');
    const where = ['r.company_id=?']; const values: (string | number)[] = [companyId];
    if (query.status) { where.push('r.status=?'); values.push(query.status); }
    if (query.partnerId) { where.push('r.partner_id=?'); values.push(query.partnerId); }
    return this.db.prepare(`SELECT r.*,p.display_name AS partner_name,s.name AS source_name FROM marketplace_commission_rules r
      LEFT JOIN marketplace_partners p ON p.id=r.partner_id LEFT JOIN marketplace_sources s ON s.id=r.source_id
      WHERE ${where.join(' AND ')} ORDER BY r.created_at DESC`).all(...values);
  }

  create(userId: string, companyId: string, input: CreateCommissionRuleDto) {
    this.accounting.assertCompanyPermission(userId, companyId, 'commissions:manage');
    this.validate(input);
    if (input.partnerId && !this.db.prepare('SELECT 1 FROM marketplace_partners WHERE id=? AND company_id=?').get(input.partnerId, companyId)) throw new NotFoundException('Partner not found in company');
    if (input.sourceId && !this.db.prepare('SELECT 1 FROM marketplace_sources WHERE id=?').get(input.sourceId)) throw new NotFoundException('Source not found');
    if (input.partnerId && input.sourceId && !this.db.prepare('SELECT 1 FROM marketplace_partners WHERE id=? AND company_id=? AND source_id=?').get(input.partnerId, companyId, input.sourceId)) {
      throw new BadRequestException('Commission partner and source do not match');
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO marketplace_commission_rules(id,company_id,source_id,partner_id,commission_type,basis,rate_bps,
      fixed_amount_minor,minimum_amount_minor,currency,eligibility_json,valid_from,valid_until,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, companyId, input.sourceId ?? null, input.partnerId ?? null, input.commissionType,
      input.basis, input.rateBps ?? null, input.fixedAmountMinor ?? null, input.minimumAmountMinor ?? null, input.currency.toUpperCase(),
      JSON.stringify(input.eligibility ?? {}), input.validFrom, input.validUntil ?? null, userId);
    this.accounting.audit(userId, 'marketplace.commission_rule_created', 'commission_rule', id, { companyId, basis: input.basis });
    return this.rule(companyId, id);
  }

  activate(userId: string, companyId: string, ruleId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'marketplace:approve');
    const rule = this.rule(companyId, ruleId);
    const approved = this.db.prepare(`SELECT 1 FROM marketplace_approval_cases WHERE company_id=? AND entity_type='commission_rule'
      AND entity_id=? AND status='approved' LIMIT 1`).get(companyId, ruleId);
    if (!approved) throw new ConflictException('Commission rule requires an approved case');
    this.db.prepare("UPDATE marketplace_commission_rules SET status='active' WHERE id=? AND company_id=?").run(ruleId, companyId);
    this.accounting.audit(userId, 'marketplace.commission_rule_activated', 'commission_rule', ruleId, { companyId });
    return this.rule(companyId, ruleId);
  }

  simulate(userId: string, companyId: string, orderId: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'commissions:manage');
    return this.calculate(companyId, orderId, false);
  }

  accrueForOrder(companyId: string, orderId: string, actorId: string | null) {
    const result = this.calculate(companyId, orderId, true);
    if (!result.totalMinor) return result;
    const expense = this.accounting.accountId(companyId, 'commissions_expense');
    const payable = this.accounting.accountId(companyId, 'commissions_payable');
    const journal = this.accounting.postEntryInTransaction(companyId, actorId, {
      currency: result.currency, description: `استحقاق عمولات الطلب ${orderId}`,
      lines: [{ accountId: expense, debitMinor: result.totalMinor, description: 'مصروف عمولات' },
        { accountId: payable, creditMinor: result.totalMinor, description: 'عمولات مستحقة الدفع' }],
    }, { type: 'order_commission', id: orderId });
    this.db.prepare(`UPDATE order_commission_lines SET journal_entry_id=? WHERE order_id=? AND status='accrued'`).run(journal.id, orderId);
    return { ...result, journalEntryId: journal.id };
  }

  reverseForOrder(companyId: string, orderId: string, actorId: string, reason: string) {
    const row = this.db.prepare(`SELECT journal_entry_id FROM order_commission_lines
      WHERE order_id=? AND status='accrued' AND journal_entry_id IS NOT NULL LIMIT 1`).get(orderId) as { journal_entry_id: string } | undefined;
    if (!row) return { reversed: false };
    const reversal = this.accounting.reverseEntryInTransaction(actorId, companyId, row.journal_entry_id, reason);
    this.db.prepare("UPDATE order_commission_lines SET status='reversed' WHERE order_id=? AND status='accrued'").run(orderId);
    return { reversed: true, reversalJournalId: reversal.id };
  }

  private calculate(companyId: string, orderId: string, persist: boolean) {
    const order = this.db.prepare('SELECT id,company_id,currency,subtotal_minor,total_minor,discount_minor FROM orders WHERE id=? AND company_id=?').get(orderId, companyId) as
      { id: string; company_id: string; currency: string; subtotal_minor: number; total_minor: number;discount_minor:number } | undefined;
    if (!order) throw new NotFoundException('Order not found in company');
    const rules = this.db.prepare(`SELECT * FROM marketplace_commission_rules WHERE company_id=? AND status='active'
      AND currency=? AND valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now') AND (valid_until IS NULL OR valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).all(companyId, order.currency) as Rule[];
    const delivery=this.db.prepare('SELECT service_variant_id,fee_minor FROM order_delivery_snapshots WHERE order_id=? AND company_id=?').get(orderId,companyId) as {service_variant_id:string;fee_minor:number}|undefined;
    if(delivery){order.subtotal_minor-=delivery.fee_minor;order.total_minor=order.subtotal_minor-order.discount_minor;}
    const orderLines = this.db.prepare('SELECT variant_id,quantity,line_total_minor FROM order_items WHERE order_id=? AND variant_id<>?').all(orderId,delivery?.service_variant_id??'') as Array<{ variant_id: string; quantity: number; line_total_minor: number }>;
    const units = orderLines.reduce((sum, line) => sum + line.quantity, 0);
    const items: CommissionItem[] = [];
    for (const rule of rules) {
      // The current order model has no partner/source attribution. Never charge a scoped rule to an unrelated order.
      if (rule.partner_id || (rule as Rule & { source_id?: string | null }).source_id) continue;
      const eligibility = this.json<{ minOrderMinor?: number; variantIds?: string[] }>(rule.eligibility_json);
      if (eligibility.minOrderMinor !== undefined && order.total_minor < eligibility.minOrderMinor) continue;
      const eligibleLines = eligibility.variantIds?.length ? orderLines.filter((line) => eligibility.variantIds!.includes(line.variant_id)) : orderLines;
      if (eligibility.variantIds?.length && !eligibleLines.length) continue;
      const basis = rule.basis === 'gross_order' ? order.subtotal_minor : rule.basis === 'net_order' ? order.total_minor : rule.basis === 'line' ? eligibleLines.reduce((sum, line) => sum + line.line_total_minor, 0) : rule.basis === 'unit' ? eligibleLines.reduce((sum, line) => sum + line.quantity, 0) : 1;
      const percentage = rule.rate_bps ? Math.floor(basis * rule.rate_bps / 10000) : 0;
      const amount = Math.max(rule.minimum_amount_minor ?? 0, percentage + (rule.fixed_amount_minor ?? 0));
      if (!amount) continue;
      items.push({ ruleId: rule.id, partnerId: rule.partner_id, basisMinor: basis, commissionMinor: amount, currency: order.currency });
    }
    const totalMinor = items.reduce((sum, item) => sum + Number(item.commissionMinor), 0);
    if (persist && items.length) {
      const add = this.db.prepare(`INSERT INTO order_commission_lines(id,order_id,rule_id,beneficiary_partner_id,basis_amount_minor,commission_amount_minor,currency,status)
        VALUES(?,?,?,?,?,?,?,'accrued')`);
      for (const item of items) add.run(randomUUID(), orderId, item.ruleId, item.partnerId ?? null, item.basisMinor, item.commissionMinor, item.currency);
    }
    return { orderId, currency: order.currency, items, totalMinor };
  }

  private validate(input: CreateCommissionRuleDto) {
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new BadRequestException('Commission currency must be uppercase ISO code');
    if (input.rateBps === undefined && input.fixedAmountMinor === undefined) throw new BadRequestException('Rate or fixed amount is required');
    if (input.validUntil && input.validFrom >= input.validUntil) throw new BadRequestException('Commission end must be after start');
    if (Number.isNaN(new Date(input.validFrom).getTime()) || (input.validUntil && Number.isNaN(new Date(input.validUntil).getTime()))) throw new BadRequestException('Invalid commission validity');
  }

  private rule(companyId: string, id: string) {
    const result = this.db.prepare('SELECT * FROM marketplace_commission_rules WHERE id=? AND company_id=?').get(id, companyId);
    if (!result) throw new NotFoundException('Commission rule not found');
    return result;
  }

  private json<T>(value: string): T { try { return JSON.parse(value) as T; } catch { return {} as T; } }
}
