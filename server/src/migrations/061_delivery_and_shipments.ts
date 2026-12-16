export const deliveryAndShipmentsMigration = `
CREATE TABLE IF NOT EXISTS x7_delivery_zones (
  id TEXT PRIMARY KEY, company_id TEXT NOT NULL, name TEXT NOT NULL,
  country TEXT NOT NULL DEFAULT '', city TEXT NOT NULL DEFAULT '',
  postal_prefix TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0, created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_zones_company ON x7_delivery_zones(company_id, active);

CREATE TABLE IF NOT EXISTS x7_delivery_methods (
  id TEXT PRIMARY KEY, company_id TEXT NOT NULL, zone_id TEXT, name TEXT NOT NULL,
  carrier TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL CHECK (kind IN ('flat','weight','free_over','pickup')),
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  free_over_minor INTEGER,
  per_kg_minor INTEGER NOT NULL DEFAULT 0 CHECK (per_kg_minor >= 0),
  min_days INTEGER NOT NULL DEFAULT 1 CHECK (min_days >= 0),
  max_days INTEGER NOT NULL DEFAULT 2 CHECK (max_days >= 0),
  max_weight_g INTEGER, cod_supported INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL,
  CHECK (max_days >= min_days)
);
CREATE INDEX IF NOT EXISTS idx_x7_methods_company ON x7_delivery_methods(company_id, zone_id, active);

CREATE TABLE IF NOT EXISTS x7_shipments (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, method_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN (
    'created','label_issued','picked_up','in_transit','out_for_delivery',
    'delivered','failed','returned','cancelled')),
  carrier TEXT NOT NULL DEFAULT '', tracking_no TEXT,
  recipient_name TEXT NOT NULL DEFAULT '', recipient_phone TEXT NOT NULL DEFAULT '',
  address_json TEXT NOT NULL DEFAULT '{}', weight_g INTEGER,
  fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  cod_minor INTEGER NOT NULL DEFAULT 0 CHECK (cod_minor >= 0),
  shipped_at_ms INTEGER, delivered_at_ms INTEGER, notes TEXT NOT NULL DEFAULT '',
  created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_shipments_order ON x7_shipments(order_id, status);
CREATE INDEX IF NOT EXISTS idx_x7_shipments_tracking ON x7_shipments(tracking_no);

CREATE TABLE IF NOT EXISTS x7_shipment_events (
  id TEXT PRIMARY KEY, shipment_id TEXT NOT NULL, status TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '', actor TEXT NOT NULL DEFAULT 'system',
  occurred_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_ship_events ON x7_shipment_events(shipment_id, occurred_at_ms);
`;
