export const manualShipmentsMigration = `
CREATE UNIQUE INDEX idx_orders_company_order_key ON orders(company_id,id);
CREATE TABLE shipments (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  order_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_transit','delivery_failed','delivered')),
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,id),
  UNIQUE(company_id,order_id),
  FOREIGN KEY(company_id,order_id) REFERENCES orders(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE shipment_events (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL,
  shipment_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_transit','delivery_failed','delivered')),
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY(company_id,shipment_id) REFERENCES shipments(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_shipments_company_status ON shipments(company_id,status,updated_at DESC);
CREATE INDEX idx_shipment_events_company_created ON shipment_events(company_id,shipment_id,created_at,id);
`;
