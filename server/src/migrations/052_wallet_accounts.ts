export const walletAccountsMigration = `
CREATE TABLE wallet_accounts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  ledger_account_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE RESTRICT,
  provider_name TEXT NOT NULL CHECK(length(trim(provider_name)) BETWEEN 2 AND 120),
  account_last4 TEXT NOT NULL CHECK(account_last4 GLOB '[0-9A-Z]*' AND length(account_last4) BETWEEN 4 AND 8),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,ledger_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_wallet_accounts_company_active ON wallet_accounts(company_id,is_active,provider_name);
ALTER TABLE customer_payment_methods ADD COLUMN wallet_account_id TEXT REFERENCES wallet_accounts(id) ON DELETE RESTRICT;
ALTER TABLE payment_receipts ADD COLUMN wallet_account_id TEXT REFERENCES wallet_accounts(id) ON DELETE RESTRICT;
DROP TRIGGER IF EXISTS customer_payment_method_enable_validate;
DROP TRIGGER IF EXISTS customer_payment_method_insert_validate;
DROP TRIGGER IF EXISTS customer_payment_proof_validate;
DROP TRIGGER IF EXISTS payment_receipt_bank_validate;
CREATE TRIGGER customer_payment_method_enable_validate BEFORE UPDATE OF is_active ON customer_payment_methods
WHEN NEW.is_active=1 AND (NOT EXISTS(SELECT 1 FROM company_payment_settings s WHERE s.company_id=NEW.company_id AND s.retention_days>0)
  OR (NEW.transfer_type='bank_transfer' AND (NEW.bank_account_id IS NULL OR NOT EXISTS(SELECT 1 FROM bank_accounts b JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1)))
  OR (NEW.transfer_type='wallet_transfer' AND NOT EXISTS(SELECT 1 FROM wallet_accounts w JOIN accounts a ON a.id=w.ledger_account_id AND a.company_id=w.company_id WHERE w.id=NEW.wallet_account_id AND w.company_id=NEW.company_id AND w.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1)
      AND NOT EXISTS(SELECT 1 FROM bank_accounts b JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1)))
BEGIN SELECT RAISE(ABORT,'payment method requires retention and active matching destination'); END;
CREATE TRIGGER customer_payment_method_insert_validate BEFORE INSERT ON customer_payment_methods
WHEN NEW.is_active=1 OR (NEW.bank_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bank_accounts b WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id))
  OR (NEW.wallet_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM wallet_accounts w WHERE w.id=NEW.wallet_account_id AND w.company_id=NEW.company_id))
  OR (NEW.transfer_type='bank_transfer' AND NEW.wallet_account_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'payment method destination must match its transfer type and company'); END;
CREATE TRIGGER customer_payment_proof_validate BEFORE INSERT ON customer_payment_proofs
WHEN NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN customer_payment_methods m ON m.id=NEW.method_id
  LEFT JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
  LEFT JOIN wallet_accounts w ON w.id=m.wallet_account_id AND w.company_id=m.company_id AND w.is_active=1
  LEFT JOIN accounts ba ON ba.id=b.ledger_account_id AND ba.company_id=b.company_id AND ba.account_type='asset' AND ba.is_posting=1 AND ba.is_active=1
  LEFT JOIN accounts wa ON wa.id=w.ledger_account_id AND wa.company_id=w.company_id AND wa.account_type='asset' AND wa.is_posting=1 AND wa.is_active=1
  JOIN company_payment_settings s ON s.company_id=NEW.company_id AND s.retention_days>0
  WHERE i.id=NEW.invoice_id AND i.company_id=NEW.company_id AND i.customer_id=NEW.customer_id AND i.currency=NEW.currency
    AND m.company_id=NEW.company_id AND m.is_active=1 AND m.currency=NEW.currency
    AND ((m.transfer_type='bank_transfer' AND ba.id IS NOT NULL) OR (m.transfer_type='wallet_transfer' AND (wa.id IS NOT NULL OR ba.id IS NOT NULL)))
    AND i.status IN ('issued','partially_paid') AND NEW.amount_minor=i.total_minor-i.paid_minor
    AND NEW.expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+'||s.retention_days||' days'))
BEGIN SELECT RAISE(ABORT,'payment proof must match an active bank or wallet destination'); END;
CREATE TRIGGER payment_receipt_bank_validate BEFORE INSERT ON payment_receipts
WHEN (NEW.method='cash' AND (NEW.bank_account_id IS NOT NULL OR NEW.wallet_account_id IS NOT NULL))
  OR (NEW.method<>'cash' AND ((NEW.bank_account_id IS NULL AND NEW.wallet_account_id IS NULL) OR (NEW.bank_account_id IS NOT NULL AND NEW.wallet_account_id IS NOT NULL)
    OR (NEW.bank_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM bank_accounts b WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id AND b.is_active=1))
    OR (NEW.wallet_account_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM wallet_accounts w WHERE w.id=NEW.wallet_account_id AND w.company_id=NEW.company_id AND w.is_active=1))))
BEGIN SELECT RAISE(ABORT,'non-cash receipts require one active bank or wallet destination'); END;
`;
