export const inventoryLedgerMigration = `
CREATE TABLE inventory_receipts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  receipt_number TEXT NOT NULL,
  receipt_type TEXT NOT NULL CHECK(receipt_type IN ('opening','purchase','adjustment')),
  reference TEXT NOT NULL,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,receipt_number),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT
);
ALTER TABLE inventory_movements ADD COLUMN receipt_id TEXT REFERENCES inventory_receipts(id) ON DELETE RESTRICT;
CREATE TRIGGER inventory_movement_ledger_required BEFORE INSERT ON inventory_movements
WHEN NEW.journal_entry_id IS NULL OR NOT EXISTS(
  SELECT 1 FROM journal_entries j WHERE j.id=NEW.journal_entry_id AND j.company_id=NEW.company_id AND j.status='posted')
BEGIN SELECT RAISE(ABORT,'inventory movement requires a posted journal in the same company'); END;
CREATE TRIGGER inventory_movement_source_required BEFORE INSERT ON inventory_movements
WHEN (NEW.movement_type IN ('opening','receipt','adjustment_in','adjustment_out') AND
  NOT EXISTS(SELECT 1 FROM inventory_receipts r WHERE r.id=NEW.receipt_id AND r.company_id=NEW.company_id
    AND r.warehouse_id=NEW.warehouse_id AND r.journal_entry_id=NEW.journal_entry_id))
  OR (NEW.movement_type='sale' AND NOT EXISTS(
    SELECT 1 FROM sales_invoice_stock_lines s JOIN sales_invoice_lines l ON l.id=s.invoice_line_id
      JOIN sales_invoices i ON i.id=l.invoice_id
    WHERE NEW.source_id=i.id||':'||NEW.variant_id AND i.warehouse_id=NEW.warehouse_id
      AND s.component_variant_id=NEW.variant_id AND i.journal_entry_id=NEW.journal_entry_id))
  OR (NEW.movement_type='sale_reversal' AND NOT EXISTS(
    SELECT 1 FROM sales_invoice_stock_lines s JOIN sales_invoice_lines l ON l.id=s.invoice_line_id
      JOIN sales_invoices i ON i.id=l.invoice_id JOIN journal_reversals r ON r.original_entry_id=i.journal_entry_id
    WHERE NEW.source_id=i.id||':'||NEW.variant_id AND i.warehouse_id=NEW.warehouse_id
      AND s.component_variant_id=NEW.variant_id AND r.reversal_entry_id=NEW.journal_entry_id))
BEGIN SELECT RAISE(ABORT,'inventory movement source does not match its posted financial document'); END;
CREATE TRIGGER inventory_movement_quantity_direction BEFORE INSERT ON inventory_movements
WHEN (NEW.movement_type IN ('sale','adjustment_out','transfer_out') AND NEW.quantity_delta>=0)
  OR (NEW.movement_type IN ('opening','receipt','adjustment_in','sale_reversal','transfer_in') AND NEW.quantity_delta<=0)
BEGIN SELECT RAISE(ABORT,'inventory movement quantity sign does not match its type'); END;
CREATE TRIGGER inventory_movement_balance_guard BEFORE INSERT ON inventory_movements
WHEN NOT EXISTS(SELECT 1 FROM inventory_balances b WHERE b.company_id=NEW.company_id AND b.warehouse_id=NEW.warehouse_id
    AND b.variant_id=NEW.variant_id)
  OR (NEW.quantity_delta<0 AND NOT EXISTS(SELECT 1 FROM inventory_balances b WHERE b.company_id=NEW.company_id
    AND b.warehouse_id=NEW.warehouse_id AND b.variant_id=NEW.variant_id AND b.on_hand-b.reserved>=-NEW.quantity_delta))
BEGIN SELECT RAISE(ABORT,'inventory balance is missing or insufficient'); END;
CREATE TRIGGER inventory_movement_apply AFTER INSERT ON inventory_movements
BEGIN
  UPDATE inventory_balances SET
    average_cost_minor=CASE WHEN NEW.quantity_delta>0 THEN
      round((on_hand*COALESCE(average_cost_minor,0)+NEW.quantity_delta*NEW.unit_cost_minor)/(on_hand+NEW.quantity_delta))
      ELSE average_cost_minor END,
    on_hand=on_hand+NEW.quantity_delta,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE company_id=NEW.company_id AND warehouse_id=NEW.warehouse_id AND variant_id=NEW.variant_id;
END;
CREATE TRIGGER inventory_receipt_no_update BEFORE UPDATE ON inventory_receipts
BEGIN SELECT RAISE(ABORT,'inventory receipts are immutable'); END;
CREATE TRIGGER inventory_receipt_no_delete BEFORE DELETE ON inventory_receipts
BEGIN SELECT RAISE(ABORT,'inventory receipts are immutable'); END;
`;
