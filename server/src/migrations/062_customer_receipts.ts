import { invoiceTaxReconciliationMigration } from './056_invoice_tax_reconciliation';
// Copy the latest issue validator without changing an applied migration checksum.
// Only the posted-journal prerequisite is deferred for an explicitly opted-in order.
const issueTrigger = invoiceTaxReconciliationMigration.slice(
  invoiceTaxReconciliationMigration.indexOf('CREATE TRIGGER invoice_issue_validate'),
  invoiceTaxReconciliationMigration.indexOf('DROP TRIGGER invoice_header_immutable'))
  .replace("NEW.journal_entry_id IS NULL OR\n    (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted'",
    "(NEW.journal_entry_id IS NULL OR (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'posted') AND NOT EXISTS(SELECT 1 FROM order_recognition_policies p WHERE p.order_id=NEW.order_id AND p.company_id=NEW.company_id AND p.recognized_at IS NULL)");
export const customerReceiptsMigration = `
CREATE TABLE order_recognition_policies (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  recognized_at TEXT, recognition_journal_id TEXT REFERENCES journal_entries(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE customer_order_receipts (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL REFERENCES companies(id),
  mode TEXT NOT NULL CHECK(mode IN ('paid','credit')),
  undertaking TEXT NOT NULL DEFAULT '', actor_id TEXT REFERENCES users(id),
  guest_session_id TEXT REFERENCES guest_sessions(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER customer_order_receipt_immutable_update BEFORE UPDATE ON customer_order_receipts
BEGIN SELECT RAISE(ABORT,'customer receipt is immutable'); END;
CREATE TRIGGER customer_order_receipt_immutable_delete BEFORE DELETE ON customer_order_receipts
BEGIN SELECT RAISE(ABORT,'customer receipt cannot be deleted'); END;
DROP TRIGGER invoice_issue_validate;
${issueTrigger}
`;
