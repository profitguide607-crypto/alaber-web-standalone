export const purchaseReceiptVariancesMigration = `
CREATE TABLE purchase_receipt_lines (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES inventory_receipts(id) ON DELETE RESTRICT,
  purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id) ON DELETE RESTRICT,
  purchase_order_line_id TEXT NOT NULL REFERENCES purchase_order_lines(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  ordered_quantity INTEGER NOT NULL CHECK(ordered_quantity>0),
  received_quantity INTEGER NOT NULL CHECK(received_quantity>0),
  ordered_unit_cost_minor INTEGER NOT NULL CHECK(ordered_unit_cost_minor>=0),
  received_unit_cost_minor INTEGER NOT NULL CHECK(received_unit_cost_minor>=0),
  price_variance_minor INTEGER NOT NULL CHECK(price_variance_minor=(received_unit_cost_minor-ordered_unit_cost_minor)*received_quantity),
  quantity_variance INTEGER NOT NULL CHECK(quantity_variance=received_quantity-ordered_quantity),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_purchase_receipt_lines_order ON purchase_receipt_lines(purchase_order_id,created_at);
CREATE INDEX idx_purchase_receipt_lines_receipt ON purchase_receipt_lines(receipt_id);
`;
