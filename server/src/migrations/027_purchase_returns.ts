export const purchaseReturnsMigration = `
CREATE TABLE purchase_returns (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  return_number TEXT NOT NULL,
  reference TEXT NOT NULL,
  total_minor INTEGER NOT NULL CHECK(total_minor>0),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  inventory_receipt_id TEXT NOT NULL UNIQUE REFERENCES inventory_receipts(id) ON DELETE RESTRICT,
  journal_entry_id TEXT NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,return_number)
);
CREATE TABLE purchase_return_lines (
  id TEXT PRIMARY KEY,
  return_id TEXT NOT NULL REFERENCES purchase_returns(id) ON DELETE RESTRICT,
  purchase_order_line_id TEXT NOT NULL REFERENCES purchase_order_lines(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity>0),
  unit_cost_minor INTEGER NOT NULL CHECK(unit_cost_minor>=0),
  total_minor INTEGER NOT NULL CHECK(total_minor=quantity*unit_cost_minor)
);
CREATE INDEX idx_purchase_returns_order ON purchase_returns(purchase_order_id,created_at);
`;
