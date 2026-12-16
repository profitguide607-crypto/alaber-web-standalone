import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';
import { CreateListingDto, CreatePartnerDto, CreateSourceDto, ListingQueryDto } from './marketplace.dto';

@Injectable()
export class MarketplaceService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}

  sources(userId: string, companyId: string) {
    this.manage(userId, companyId);
    return this.db.prepare(`SELECT s.*,COUNT(DISTINCT l.id) AS listing_count,COUNT(DISTINCT p.id) AS partner_count
      FROM marketplace_sources s LEFT JOIN marketplace_listings l ON l.source_id=s.id AND l.company_id=?
      LEFT JOIN marketplace_partners p ON p.source_id=s.id AND p.company_id=?
      GROUP BY s.id ORDER BY s.name`).all(companyId, companyId);
  }

  createSource(userId: string, companyId: string, input: CreateSourceDto) {
    this.manage(userId, companyId);
    const id = randomUUID();
    try {
      this.db.prepare(`INSERT INTO marketplace_sources(id,code,name,source_type,base_url,country_code,created_by)
        VALUES(?,?,?,?,?,?,?)`).run(id, input.code.trim(), input.name.trim(), input.sourceType,
        input.baseUrl ?? null, input.countryCode?.toUpperCase() ?? null, userId);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('Source code already exists');
      throw error;
    }
    this.audit(userId, 'marketplace.source_created', 'marketplace_source', id, { companyId, code: input.code });
    return this.db.prepare('SELECT * FROM marketplace_sources WHERE id=?').get(id);
  }

  partners(userId: string, companyId: string) {
    this.manage(userId, companyId);
    return this.db.prepare(`SELECT p.*,s.code AS source_code,s.name AS source_name
      FROM marketplace_partners p LEFT JOIN marketplace_sources s ON s.id=p.source_id
      WHERE p.company_id=? ORDER BY p.updated_at DESC`).all(companyId);
  }

  createPartner(userId: string, companyId: string, input: CreatePartnerDto) {
    this.manage(userId, companyId);
    if (input.sourceId && !this.db.prepare('SELECT 1 FROM marketplace_sources WHERE id=?').get(input.sourceId)) {
      throw new NotFoundException('Source not found');
    }
    const id = randomUUID();
    try {
      this.db.prepare(`INSERT INTO marketplace_partners(id,company_id,source_id,display_name,legal_name,partner_type,country_code,contact_json,created_by)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id, companyId, input.sourceId ?? null, input.displayName.trim(), input.legalName?.trim() ?? null,
        input.partnerType, input.countryCode?.toUpperCase() ?? null, JSON.stringify(input.contactJson ?? {}), userId);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('Partner name already exists in this company');
      throw error;
    }
    this.audit(userId, 'marketplace.partner_created', 'marketplace_partner', id, { companyId, partnerType: input.partnerType });
    return this.db.prepare('SELECT * FROM marketplace_partners WHERE id=?').get(id);
  }

  listings(userId: string, companyId: string, query: ListingQueryDto) {
    this.manage(userId, companyId);
    const filters = ['l.company_id=?'];
    const values: (string | number)[] = [companyId];
    const add = (sql: string, value: string | number) => { filters.push(sql); values.push(value); };
    if (query.sourceId) add('l.source_id=?', query.sourceId);
    if (query.partnerType) add('p.partner_type=?', query.partnerType);
    if (query.listingMode) add('l.listing_mode=?', query.listingMode);
    if (query.fulfillmentMode) add('l.fulfillment_mode=?', query.fulfillmentMode);
    if (query.status) add('l.status=?', query.status);
    if (query.minUnits !== undefined) add('COALESCE(l.min_units,0)>=?', query.minUnits);
    if (query.maxUnits !== undefined) add('COALESCE(l.min_units,0)<=?', query.maxUnits);
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;
    const rows = this.db.prepare(`SELECT l.*,s.name AS source_name,s.source_type,p.display_name AS partner_name,p.partner_type,
        p.approval_status AS partner_approval
      FROM marketplace_listings l JOIN marketplace_partners p ON p.id=l.partner_id
      LEFT JOIN marketplace_sources s ON s.id=l.source_id
      WHERE ${filters.join(' AND ')} ORDER BY l.updated_at DESC LIMIT ? OFFSET ?`).all(...values, limit, offset);
    return { items: rows, limit, offset };
  }

  createListing(userId: string, companyId: string, input: CreateListingDto) {
    this.manage(userId, companyId);
    const partner = this.db.prepare('SELECT id,source_id FROM marketplace_partners WHERE id=? AND company_id=?').get(input.partnerId, companyId) as
      { id: string; source_id: string | null } | undefined;
    if (!partner) throw new NotFoundException('Partner not found in company');
    if (input.sourceId && !this.db.prepare('SELECT 1 FROM marketplace_sources WHERE id=?').get(input.sourceId)) {
      throw new NotFoundException('Source not found');
    }
    if (input.variantId && !this.db.prepare('SELECT 1 FROM product_variants WHERE id=? AND is_active=1').get(input.variantId)) {
      throw new NotFoundException('Active product variant not found');
    }
    if (input.minUnits === undefined && input.minValueMinor === undefined && input.listingMode === 'wholesale') {
      throw new BadRequestException('Wholesale listings need a documented MOQ or minimum value, or an explicit unknown policy');
    }
    const id = randomUUID();
    try {
      this.db.prepare(`INSERT INTO marketplace_listings(id,company_id,source_id,partner_id,variant_id,external_listing_id,source_url,
        listing_mode,fulfillment_mode,condition,currency,min_units,min_value_minor,lead_time_days,expiry_capability,source_facts_json,
        source_policy_version,evidence_url,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        id, companyId, input.sourceId ?? partner.source_id, input.partnerId, input.variantId ?? null, input.externalListingId ?? null,
        input.sourceUrl ?? null, input.listingMode, input.fulfillmentMode, input.condition ?? 'new', input.currency?.toUpperCase() ?? null,
        input.minUnits ?? null, input.minValueMinor ?? null, input.leadTimeDays ?? null, input.expiryCapability ?? 'unknown',
        JSON.stringify(input.sourceFactsJson ?? {}), input.sourcePolicyVersion ?? null, input.evidenceUrl ?? null, userId);
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new ConflictException('External listing already exists for this source');
      throw error;
    }
    this.audit(userId, 'marketplace.listing_created', 'marketplace_listing', id, { companyId, partnerId: input.partnerId });
    return this.db.prepare('SELECT * FROM marketplace_listings WHERE id=?').get(id);
  }

  submitApproval(userId: string, companyId: string, entityType: string, entityId: string, approvalType: string, evidence: Record<string, unknown> = {}) {
    this.manage(userId, companyId);
    if (!['partner','listing','category','fulfillment','buyer_eligibility','offer','commission_rule'].includes(entityType)) {
      throw new BadRequestException('Unsupported approval entity');
    }
    const entityTables: Record<string, string> = {
      partner: 'marketplace_partners', listing: 'marketplace_listings', offer: 'marketplace_offers',
      commission_rule: 'marketplace_commission_rules',
    };
    const table = entityTables[entityType];
    if (table && !this.db.prepare(`SELECT 1 FROM ${table} WHERE id=? AND company_id=?`).get(entityId, companyId)) {
      throw new NotFoundException('Approval entity not found in company');
    }
    if (!table && entityType === 'category' && !this.db.prepare('SELECT 1 FROM categories WHERE id=?').get(entityId)) {
      throw new NotFoundException('Approval entity not found');
    }
    if (!table && entityType !== 'category') {
      throw new BadRequestException('Approval entity type is not backed by a verifiable marketplace record');
    }
    const existing = this.db.prepare(`SELECT id FROM marketplace_approval_cases WHERE company_id=? AND entity_type=? AND entity_id=?
      AND status IN ('draft','submitted','under_review')`).get(companyId, entityType, entityId);
    if (existing) throw new ConflictException('An approval case is already open');
    const id = randomUUID();
    this.db.prepare(`INSERT INTO marketplace_approval_cases(id,company_id,entity_type,entity_id,approval_type,status,submitted_by,evidence_json,submitted_at)
      VALUES(?,?,?,?,?,'submitted',?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`).run(id, companyId, entityType, entityId, approvalType, userId, JSON.stringify(evidence));
    this.audit(userId, 'marketplace.approval_submitted', 'marketplace_approval_case', id, { companyId, entityType, entityId });
    return this.db.prepare('SELECT * FROM marketplace_approval_cases WHERE id=?').get(id);
  }

  approvals(userId: string, companyId: string, status = 'submitted') {
    this.manage(userId, companyId);
    return this.db.prepare(`SELECT * FROM marketplace_approval_cases WHERE company_id=? AND status=? ORDER BY created_at`).all(companyId, status);
  }

  private manage(userId: string, companyId: string) { this.accounting.assertCompanyPermission(userId, companyId, 'marketplace:manage'); }
  private get db() { return this.store.database; }
  private audit(userId: string, action: string, entityType: string, entityId: string, metadata: Record<string, unknown>) {
    this.accounting.audit(userId, action, entityType, entityId, metadata);
  }
}
