export const customerWhatsappRegistrationMigration = `
CREATE TABLE IF NOT EXISTS x7_customer_registrations (
  id TEXT PRIMARY KEY, phone_e164 TEXT NOT NULL, display_name TEXT NOT NULL DEFAULT '',
  customer_kind TEXT NOT NULL CHECK (customer_kind IN ('cash','credit')),
  status TEXT NOT NULL CHECK (status IN (
    'pending_otp','otp_verified','pending_documents','pending_review','approved','rejected')),
  trade_name TEXT, commercial_registration_no TEXT, cr_document_key TEXT,
  otp_hash TEXT, otp_expires_at_ms INTEGER,
  otp_attempts INTEGER NOT NULL DEFAULT 0 CHECK (otp_attempts >= 0),
  otp_consumed_at_ms INTEGER, otp_last_sent_at_ms INTEGER,
  otp_send_count INTEGER NOT NULL DEFAULT 0,
  customer_id TEXT, rejection_reason TEXT,
  created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_x7_reg_phone_live
  ON x7_customer_registrations(phone_e164) WHERE status <> 'rejected';
CREATE INDEX IF NOT EXISTS idx_x7_reg_status ON x7_customer_registrations(status, created_at_ms);

CREATE TABLE IF NOT EXISTS x7_loyalty_cards (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, card_no TEXT NOT NULL UNIQUE,
  tier TEXT NOT NULL DEFAULT 'basic' CHECK (tier IN ('basic','silver','gold','platinum')),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
  lifetime_spend_minor INTEGER NOT NULL DEFAULT 0 CHECK (lifetime_spend_minor >= 0),
  issued_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_loyalty_customer ON x7_loyalty_cards(customer_id);

CREATE TABLE IF NOT EXISTS x7_offer_claims (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, offer_id TEXT NOT NULL,
  claimed_at_ms INTEGER NOT NULL, used_at_ms INTEGER,
  UNIQUE (customer_id, offer_id)
);

CREATE TABLE IF NOT EXISTS x7_reorder_history (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, source_order_id TEXT NOT NULL,
  new_order_id TEXT, requested_at_ms INTEGER NOT NULL
);
`;
