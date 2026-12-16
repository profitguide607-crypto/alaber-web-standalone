export const multiCurrencyAccountsMigration = `
ALTER TABLE accounts ADD COLUMN currency_mode TEXT NOT NULL DEFAULT 'single' CHECK(currency_mode IN ('single','multi'));
CREATE TABLE account_currency_support (
  account_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(account_id,currency),
  FOREIGN KEY(company_id,account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_account_currency_support_company ON account_currency_support(company_id,currency,is_active);
UPDATE accounts SET currency_mode='multi' WHERE system_key LIKE 'bank:%' OR system_key LIKE 'wallet:%';
INSERT OR IGNORE INTO account_currency_support(account_id,company_id,currency)
SELECT b.ledger_account_id,b.company_id,c.functional_currency FROM bank_accounts b JOIN companies c ON c.id=b.company_id WHERE c.functional_currency IS NOT NULL;
INSERT OR IGNORE INTO account_currency_support(account_id,company_id,currency)
SELECT w.ledger_account_id,w.company_id,w.currency FROM wallet_accounts w;
`;
