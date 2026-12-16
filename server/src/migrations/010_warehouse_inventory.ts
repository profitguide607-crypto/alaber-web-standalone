export const warehouseInventoryMigration = `
ALTER TABLE product_variants ADD COLUMN item_kind TEXT NOT NULL DEFAULT 'stock'
  CHECK (item_kind IN ('stock','service','bundle'));
CREATE TABLE bundle_components (
  bundle_variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  component_variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK (quantity>0),
  PRIMARY KEY(bundle_variant_id,component_variant_id),
  CHECK(bundle_variant_id<>component_variant_id)
);
CREATE TRIGGER bundle_parent_guard BEFORE INSERT ON bundle_components
WHEN (SELECT item_kind FROM product_variants WHERE id=NEW.bundle_variant_id)<>'bundle'
  OR (SELECT item_kind FROM product_variants WHERE id=NEW.component_variant_id)<>'stock'
BEGIN SELECT RAISE(ABORT,'bundle requires a bundle parent and stock components'); END;
CREATE TRIGGER bundle_component_guard BEFORE UPDATE OF item_kind ON product_variants
WHEN NEW.item_kind<>'stock' AND EXISTS(SELECT 1 FROM bundle_components WHERE component_variant_id=NEW.id)
BEGIN SELECT RAISE(ABORT,'bundle components must remain stock items'); END;
CREATE TABLE inventory_balances (
  company_id TEXT NOT NULL,
  warehouse_id TEXT NOT NULL,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  on_hand INTEGER NOT NULL DEFAULT 0 CHECK(on_hand>=0),
  reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved>=0 AND reserved<=on_hand),
  average_cost_minor INTEGER CHECK(average_cost_minor IS NULL OR average_cost_minor>=0),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(warehouse_id,variant_id),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_inventory_company_variant ON inventory_balances(company_id,variant_id);
CREATE TABLE inventory_movements (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('opening','receipt','adjustment_in','adjustment_out','sale','sale_reversal','sales_return','transfer_in','transfer_out')),
  quantity_delta INTEGER NOT NULL CHECK(quantity_delta<>0),
  unit_cost_minor INTEGER NOT NULL CHECK(unit_cost_minor>=0),
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT,
  UNIQUE(source_type,source_id,warehouse_id,variant_id)
);
CREATE INDEX idx_inventory_movements_statement ON inventory_movements(company_id,warehouse_id,variant_id,created_at);
CREATE TRIGGER inventory_movement_no_update BEFORE UPDATE ON inventory_movements
BEGIN SELECT RAISE(ABORT,'inventory movements are immutable'); END;
CREATE TRIGGER inventory_movement_no_delete BEFORE DELETE ON inventory_movements
BEGIN SELECT RAISE(ABORT,'inventory movements are immutable'); END;
CREATE TABLE inventory_idempotency (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  result_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(company_id,idempotency_key)
);
-- Legacy inventory has no legal entity or warehouse. It is deliberately not copied into either company.
`;
