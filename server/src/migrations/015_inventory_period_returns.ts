export const inventoryPeriodReturnsMigration = `
ALTER TABLE inventory_balances ADD COLUMN last_movement_id TEXT REFERENCES inventory_movements(id) ON DELETE RESTRICT;
DROP TRIGGER inventory_movement_apply;
CREATE TRIGGER inventory_balance_insert_zero BEFORE INSERT ON inventory_balances
WHEN NEW.on_hand<>0 OR NEW.reserved<>0 OR NEW.average_cost_minor IS NOT NULL OR NEW.last_movement_id IS NOT NULL
BEGIN SELECT RAISE(ABORT,'inventory balances begin at zero and are changed only by movements'); END;
CREATE TRIGGER inventory_balance_movement_only BEFORE UPDATE OF on_hand,average_cost_minor ON inventory_balances
WHEN NEW.last_movement_id IS OLD.last_movement_id OR NOT EXISTS(
  SELECT 1 FROM inventory_movements m WHERE m.id=NEW.last_movement_id AND m.company_id=NEW.company_id
    AND m.warehouse_id=NEW.warehouse_id AND m.variant_id=NEW.variant_id
    AND m.id=(SELECT x.id FROM inventory_movements x WHERE x.company_id=NEW.company_id
      AND x.warehouse_id=NEW.warehouse_id AND x.variant_id=NEW.variant_id ORDER BY x.rowid DESC LIMIT 1))
BEGIN SELECT RAISE(ABORT,'inventory balance changes require its latest immutable movement'); END;
CREATE TRIGGER inventory_movement_apply AFTER INSERT ON inventory_movements
BEGIN
  UPDATE inventory_balances SET
    average_cost_minor=CASE WHEN NEW.quantity_delta>0 THEN
      round((on_hand*COALESCE(average_cost_minor,0)+NEW.quantity_delta*NEW.unit_cost_minor)/(on_hand+NEW.quantity_delta))
      ELSE average_cost_minor END,
    on_hand=on_hand+NEW.quantity_delta,last_movement_id=NEW.id,
    updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
  WHERE company_id=NEW.company_id AND warehouse_id=NEW.warehouse_id AND variant_id=NEW.variant_id;
END;
CREATE TABLE sales_returns (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  return_number TEXT NOT NULL,
  reason TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  cost_minor INTEGER NOT NULL CHECK(cost_minor>=0),
  customer_credit_minor INTEGER NOT NULL CHECK(customer_credit_minor>=0 AND customer_credit_minor<=amount_minor),
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,return_number),UNIQUE(company_id,idempotency_key),UNIQUE(company_id,id),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT
);
CREATE TABLE sales_return_lines (
  id TEXT PRIMARY KEY,
  sales_return_id TEXT NOT NULL REFERENCES sales_returns(id) ON DELETE RESTRICT,
  invoice_line_id TEXT NOT NULL REFERENCES sales_invoice_lines(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  quantity INTEGER NOT NULL CHECK(quantity>0),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  cost_minor INTEGER NOT NULL CHECK(cost_minor>=0)
);
DROP TRIGGER inventory_movement_quantity_direction;
CREATE TRIGGER inventory_movement_quantity_direction BEFORE INSERT ON inventory_movements
WHEN (NEW.movement_type IN ('sale','adjustment_out','transfer_out') AND NEW.quantity_delta>=0)
  OR (NEW.movement_type IN ('opening','receipt','adjustment_in','sale_reversal','sales_return','transfer_in') AND NEW.quantity_delta<=0)
BEGIN SELECT RAISE(ABORT,'inventory movement quantity sign does not match its type'); END;
CREATE TRIGGER sales_return_validate BEFORE INSERT ON sales_returns
WHEN NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN journal_entries j ON j.id=NEW.journal_entry_id
  WHERE i.id=NEW.invoice_id AND i.company_id=NEW.company_id AND i.warehouse_id=NEW.warehouse_id
    AND i.status IN ('issued','partially_paid','paid') AND j.status='posted' AND j.company_id=NEW.company_id)
BEGIN SELECT RAISE(ABORT,'return must reference an issued invoice and posted journal'); END;
CREATE TRIGGER sales_return_no_update BEFORE UPDATE ON sales_returns
BEGIN SELECT RAISE(ABORT,'sales returns are immutable'); END;
CREATE TRIGGER sales_return_no_delete BEFORE DELETE ON sales_returns
BEGIN SELECT RAISE(ABORT,'sales returns cannot be deleted'); END;
CREATE TRIGGER sales_return_line_validate BEFORE INSERT ON sales_return_lines
WHEN NOT EXISTS(SELECT 1 FROM sales_returns r JOIN sales_invoice_lines l ON l.invoice_id=r.invoice_id
  WHERE r.id=NEW.sales_return_id AND l.id=NEW.invoice_line_id AND l.variant_id=NEW.variant_id
    AND NEW.amount_minor=NEW.quantity*l.unit_price_minor)
BEGIN SELECT RAISE(ABORT,'return line must match invoice price and item'); END;
CREATE TRIGGER sales_return_line_no_update BEFORE UPDATE ON sales_return_lines
BEGIN SELECT RAISE(ABORT,'return lines are immutable'); END;
CREATE TRIGGER sales_return_line_no_delete BEFORE DELETE ON sales_return_lines
BEGIN SELECT RAISE(ABORT,'return lines cannot be deleted'); END;
CREATE TRIGGER inventory_movement_source_return BEFORE INSERT ON inventory_movements
WHEN NEW.movement_type='sales_return' AND NOT EXISTS(
  SELECT 1 FROM sales_returns r JOIN sales_return_lines l ON l.sales_return_id=r.id
  JOIN sales_invoice_stock_lines sl ON sl.invoice_line_id=l.invoice_line_id
  WHERE NEW.source_id LIKE r.id||':'||NEW.variant_id||':%' AND r.company_id=NEW.company_id AND r.warehouse_id=NEW.warehouse_id
    AND sl.component_variant_id=NEW.variant_id AND r.journal_entry_id=NEW.journal_entry_id)
BEGIN SELECT RAISE(ABORT,'return movement must match a posted sales return'); END;
CREATE TRIGGER fiscal_period_no_reopen BEFORE UPDATE OF status ON fiscal_periods
WHEN OLD.status='closed' AND NEW.status<>'closed'
BEGIN SELECT RAISE(ABORT,'closed accounting periods cannot be reopened'); END;
CREATE TRIGGER fiscal_period_closed_immutable BEFORE UPDATE ON fiscal_periods
WHEN OLD.status='closed' AND (NEW.company_id<>OLD.company_id OR NEW.starts_on<>OLD.starts_on OR NEW.ends_on<>OLD.ends_on)
BEGIN SELECT RAISE(ABORT,'closed accounting period dates are immutable'); END;
CREATE TRIGGER fiscal_period_no_delete BEFORE DELETE ON fiscal_periods
WHEN OLD.status='closed'
BEGIN SELECT RAISE(ABORT,'closed accounting periods cannot be deleted'); END;
`;
