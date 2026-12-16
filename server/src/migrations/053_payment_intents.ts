export const paymentIntentsMigration = `
CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id),
  customer_id TEXT NOT NULL REFERENCES customers(id),
  method_id TEXT NOT NULL REFERENCES customer_payment_methods(id),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'awaiting_user_action' CHECK (status IN ('awaiting_user_action','returned','pending_provider','succeeded','failed','expired','cancelled')),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_intents_invoice ON payment_intents(company_id, invoice_id, status);
CREATE TABLE IF NOT EXISTS payment_attempts (
  id TEXT PRIMARY KEY,
  intent_id TEXT NOT NULL REFERENCES payment_intents(id),
  package_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting_user_action' CHECK (status IN ('awaiting_user_action','returned','pending_provider','succeeded','failed')),
  external_reference TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  returned_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_intent ON payment_attempts(intent_id, created_at);
CREATE TABLE IF NOT EXISTS payment_provider_events (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  intent_id TEXT,
  payload_hash TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(provider, event_id)
);
`;
