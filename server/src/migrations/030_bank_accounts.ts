export const bankAccountsMigration = `
CREATE TABLE bank_accounts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  ledger_account_id TEXT NOT NULL UNIQUE,
  bank_name TEXT NOT NULL,
  account_last4 TEXT NOT NULL CHECK(account_last4 GLOB '[0-9][0-9][0-9][0-9]'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,ledger_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_bank_accounts_company_active ON bank_accounts(company_id,is_active,bank_name);
ALTER TABLE payment_receipts ADD COLUMN bank_account_id TEXT REFERENCES bank_accounts(id) ON DELETE RESTRICT;
CREATE INDEX idx_payment_receipts_bank ON payment_receipts(company_id,bank_account_id,received_at);
CREATE TRIGGER payment_receipt_bank_validate BEFORE INSERT ON payment_receipts
WHEN (NEW.method='cash' AND NEW.bank_account_id IS NOT NULL)
  OR (NEW.method<>'cash' AND (NEW.bank_account_id IS NULL OR NOT EXISTS(
    SELECT 1 FROM bank_accounts b WHERE b.id=NEW.bank_account_id
      AND b.company_id=NEW.company_id AND b.is_active=1)))
BEGIN SELECT RAISE(ABORT,'non-cash receipts require an active company bank account'); END;
`;
