export const alaberConnectMigration = `
CREATE TABLE whatsapp_settings (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
  whatsapp_number TEXT,
  phone_number_id TEXT,
  waba_id TEXT,
  encrypted_access_token TEXT,
  access_token_nonce TEXT,
  access_token_tag TEXT,
  assistant_name TEXT NOT NULL DEFAULT 'AlABER Assistant',
  assistant_locale TEXT NOT NULL DEFAULT 'ar',
  is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((encrypted_access_token IS NULL AND access_token_nonce IS NULL AND access_token_tag IS NULL)
      OR (encrypted_access_token IS NOT NULL AND access_token_nonce IS NOT NULL AND access_token_tag IS NOT NULL))
);
CREATE INDEX idx_whatsapp_settings_phone ON whatsapp_settings(phone_number_id);
CREATE TABLE merchant_knowledge (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL UNIQUE REFERENCES companies(id) ON DELETE CASCADE,
  store_api_url TEXT,
  encrypted_store_api_key TEXT,
  store_api_key_nonce TEXT,
  store_api_key_tag TEXT,
  welcome_message TEXT NOT NULL DEFAULT '',
  non_registered_message TEXT NOT NULL DEFAULT '',
  return_policy TEXT NOT NULL DEFAULT '',
  payment_methods TEXT NOT NULL DEFAULT '',
  shipping_zones TEXT NOT NULL DEFAULT '',
  faqs_json TEXT NOT NULL DEFAULT '[]',
  features_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK ((encrypted_store_api_key IS NULL AND store_api_key_nonce IS NULL AND store_api_key_tag IS NULL)
      OR (encrypted_store_api_key IS NOT NULL AND store_api_key_nonce IS NOT NULL AND store_api_key_tag IS NOT NULL))
);
CREATE TABLE whatsapp_conversations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  conversation_key TEXT NOT NULL,
  customer_phone TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','handoff')),
  message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count>=0),
  last_message_at TEXT,
  last_inbound_at TEXT,
  last_outbound_at TEXT,
  last_event_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,conversation_key),
  UNIQUE(company_id,last_event_id)
);
CREATE INDEX idx_whatsapp_conversations_company ON whatsapp_conversations(company_id,updated_at);
`;
