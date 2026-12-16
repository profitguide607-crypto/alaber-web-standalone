export const supplierPaymentsMigration = `
CREATE TABLE supplier_payments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  supplier_partner_id TEXT NOT NULL REFERENCES marketplace_partners(id) ON DELETE RESTRICT,
  payment_number TEXT NOT NULL,
  reference TEXT NOT NULL,
  payment_account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
  journal_entry_id TEXT NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  paid_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,payment_number), UNIQUE(company_id,idempotency_key)
);
CREATE TABLE supplier_payment_allocations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL REFERENCES supplier_payments(id) ON DELETE RESTRICT,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
  UNIQUE(payment_id,purchase_order_id)
);
CREATE INDEX idx_supplier_payments_supplier ON supplier_payments(company_id,supplier_partner_id,created_at);
CREATE INDEX idx_supplier_payment_allocations_order ON supplier_payment_allocations(purchase_order_id);
`;
