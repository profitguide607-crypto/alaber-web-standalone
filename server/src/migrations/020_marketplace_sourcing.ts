export const marketplaceSourcingMigration = `
CREATE TABLE marketplace_sources (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK(source_type IN ('direct_supplier','marketplace','b2b_wholesale','dropship','brand_wholesale','broker_network')),
  base_url TEXT,
  country_code TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','paused','retired')),
  capabilities_json TEXT NOT NULL DEFAULT '{}',
  policy_version TEXT,
  policy_effective_at TEXT,
  last_synced_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE marketplace_partners (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  source_id TEXT REFERENCES marketplace_sources(id) ON DELETE RESTRICT,
  display_name TEXT NOT NULL,
  legal_name TEXT,
  partner_type TEXT NOT NULL CHECK(partner_type IN ('supplier','brand','broker','agent','sales_rep','consignment_owner','marketplace_operator')),
  approval_status TEXT NOT NULL DEFAULT 'draft' CHECK(approval_status IN ('draft','submitted','approved','restricted','rejected','suspended')),
  country_code TEXT,
  contact_json TEXT NOT NULL DEFAULT '{}',
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,display_name)
);
CREATE TABLE marketplace_listings (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  source_id TEXT REFERENCES marketplace_sources(id) ON DELETE RESTRICT,
  partner_id TEXT NOT NULL REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  variant_id TEXT REFERENCES product_variants(id) ON DELETE RESTRICT,
  external_listing_id TEXT,
  source_url TEXT,
  listing_mode TEXT NOT NULL CHECK(listing_mode IN ('direct','ready_to_ship','rfq','dropship','consignment','wholesale','agent_offer')),
  fulfillment_mode TEXT NOT NULL CHECK(fulfillment_mode IN ('supplier','retailer','platform','third_party')),
  condition TEXT NOT NULL DEFAULT 'new' CHECK(condition IN ('new','used','refurbished','custom','consignment')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_approval','active','paused','rejected','retired')),
  currency TEXT CHECK(currency IS NULL OR length(currency)=3),
  min_units INTEGER,
  min_value_minor INTEGER,
  lead_time_days INTEGER,
  expiry_capability TEXT NOT NULL DEFAULT 'unknown' CHECK(expiry_capability IN ('unsupported','unknown','optional_lot_level','required_for_category')),
  source_facts_json TEXT NOT NULL DEFAULT '{}',
  source_policy_version TEXT,
  evidence_url TEXT,
  valid_from TEXT,
  valid_until TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(min_units IS NULL OR min_units > 0),
  CHECK(min_value_minor IS NULL OR min_value_minor >= 0),
  CHECK(lead_time_days IS NULL OR lead_time_days >= 0),
  UNIQUE(company_id,source_id,external_listing_id)
);
CREATE TABLE marketplace_price_tiers (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES marketplace_listings(id) ON DELETE CASCADE,
  min_units INTEGER NOT NULL CHECK(min_units > 0),
  unit_price_minor INTEGER NOT NULL CHECK(unit_price_minor >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  UNIQUE(listing_id,min_units,valid_from)
);
CREATE TABLE marketplace_lots (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  listing_id TEXT REFERENCES marketplace_listings(id) ON DELETE RESTRICT,
  partner_id TEXT REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  lot_number TEXT NOT NULL,
  manufactured_at TEXT,
  expires_at TEXT,
  quantity INTEGER NOT NULL CHECK(quantity >= 0),
  reserved_quantity INTEGER NOT NULL DEFAULT 0 CHECK(reserved_quantity >= 0 AND reserved_quantity <= quantity),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','quarantined','expired','cleared','liquidated')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,variant_id,lot_number)
);
CREATE TABLE marketplace_approval_cases (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('partner','listing','category','fulfillment','buyer_eligibility','offer','commission_rule')),
  entity_id TEXT NOT NULL,
  approval_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','under_review','approved','restricted','rejected','suspended','expired')),
  submitted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reviewed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  submitted_at TEXT,
  reviewed_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE marketplace_offers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  listing_id TEXT REFERENCES marketplace_listings(id) ON DELETE RESTRICT,
  offer_type TEXT NOT NULL CHECK(offer_type IN ('percent','fixed','bogo','bundle','quantity_tier','coupon','time_deal','free_shipping','price_match','make_an_offer')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_approval','scheduled','active','paused','expired','cancelled')),
  value_minor INTEGER,
  value_bps INTEGER,
  currency TEXT,
  scope_json TEXT NOT NULL DEFAULT '{}',
  eligibility_json TEXT NOT NULL DEFAULT '{}',
  funding_party TEXT NOT NULL DEFAULT 'retailer' CHECK(funding_party IN ('retailer','supplier','platform','shared','unknown')),
  stackable INTEGER NOT NULL DEFAULT 0 CHECK(stackable IN (0,1)),
  max_redemptions INTEGER,
  starts_at TEXT,
  ends_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(value_minor IS NULL OR value_minor >= 0),
  CHECK(value_bps IS NULL OR value_bps BETWEEN 1 AND 10000),
  CHECK(max_redemptions IS NULL OR max_redemptions > 0)
);
CREATE TABLE marketplace_commission_rules (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  source_id TEXT REFERENCES marketplace_sources(id) ON DELETE RESTRICT,
  partner_id TEXT REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  commission_type TEXT NOT NULL CHECK(commission_type IN ('subscription','listing','sale','referral','payment','fulfillment','storage','return','liquidation','advertising','other')),
  basis TEXT NOT NULL CHECK(basis IN ('gross_order','net_order','line','unit','fixed')),
  rate_bps INTEGER CHECK(rate_bps IS NULL OR rate_bps BETWEEN 0 AND 10000),
  fixed_amount_minor INTEGER CHECK(fixed_amount_minor IS NULL OR fixed_amount_minor >= 0),
  minimum_amount_minor INTEGER CHECK(minimum_amount_minor IS NULL OR minimum_amount_minor >= 0),
  currency TEXT,
  eligibility_json TEXT NOT NULL DEFAULT '{}',
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_approval','active','expired','cancelled')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(rate_bps IS NOT NULL OR fixed_amount_minor IS NOT NULL)
);
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  supplier_partner_id TEXT NOT NULL REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  order_number TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','pending_approval','approved','rejected','ordered','partially_received','received','cancelled')),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK(subtotal_minor >= 0),
  requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approval_reason TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,idempotency_key)
);
CREATE TABLE purchase_order_lines (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  listing_id TEXT REFERENCES marketplace_listings(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_cost_minor INTEGER NOT NULL CHECK(unit_cost_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK(line_total_minor = quantity * unit_cost_minor),
  received_quantity INTEGER NOT NULL DEFAULT 0 CHECK(received_quantity >= 0 AND received_quantity <= quantity),
  lot_policy_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE order_commission_lines (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  rule_id TEXT REFERENCES marketplace_commission_rules(id) ON DELETE RESTRICT,
  beneficiary_partner_id TEXT REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  beneficiary_user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  basis_amount_minor INTEGER NOT NULL CHECK(basis_amount_minor >= 0),
  commission_amount_minor INTEGER NOT NULL CHECK(commission_amount_minor >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  status TEXT NOT NULL DEFAULT 'accrued' CHECK(status IN ('accrued','approved','paid','reversed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_marketplace_listings_filter ON marketplace_listings(company_id,status,listing_mode,fulfillment_mode,partner_id);
CREATE INDEX idx_marketplace_listings_moq ON marketplace_listings(company_id,min_units,min_value_minor);
CREATE INDEX idx_marketplace_approvals_queue ON marketplace_approval_cases(company_id,status,entity_type,created_at);
CREATE INDEX idx_marketplace_offers_active ON marketplace_offers(company_id,status,starts_at,ends_at);
CREATE INDEX idx_marketplace_lots_expiry ON marketplace_lots(company_id,variant_id,status,expires_at);
CREATE INDEX idx_purchase_orders_queue ON purchase_orders(company_id,status,created_at);
CREATE INDEX idx_order_commissions_order ON order_commission_lines(order_id,status);
INSERT INTO permissions(id,code,description) VALUES
  ('perm-marketplace-manage','marketplace:manage','إدارة المصادر والشركاء والقوائم'),
  ('perm-marketplace-approve','marketplace:approve','اعتماد الشركاء والقوائم والعروض'),
  ('perm-commissions-manage','commissions:manage','إدارة قواعد العمولات والتسويات'),
  ('perm-purchasing-write','purchasing:write','إنشاء واعتماد أوامر الشراء');
INSERT INTO role_permissions(role_id,permission_id)
SELECT 'role-admin',id FROM permissions WHERE code IN ('marketplace:manage','marketplace:approve','commissions:manage','purchasing:write');
INSERT INTO role_permissions(role_id,permission_id)
SELECT 'role-accountant',id FROM permissions WHERE code IN ('commissions:manage');
INSERT INTO role_permissions(role_id,permission_id)
SELECT 'role-inventory-manager',id FROM permissions WHERE code IN ('purchasing:write');
`;
