export const purchaseReceiptsLotsMigration = `
ALTER TABLE inventory_receipts ADD COLUMN purchase_order_id TEXT REFERENCES purchase_orders(id) ON DELETE RESTRICT;
CREATE INDEX idx_inventory_receipts_purchase_order ON inventory_receipts(purchase_order_id);
CREATE INDEX idx_purchase_order_lines_receipt ON purchase_order_lines(purchase_order_id,variant_id,received_quantity);
`;
