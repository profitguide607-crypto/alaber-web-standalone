export const alaberConnectSchemaMigration = `
ALTER TABLE whatsapp_settings RENAME TO merchants_connect_settings;
ALTER TABLE merchants_connect_settings RENAME COLUMN company_id TO merchant_id;
UPDATE merchants_connect_settings SET assistant_locale='en'
  WHERE assistant_locale IS NULL OR assistant_locale NOT IN ('ye','sa','eg','en');
CREATE INDEX idx_merchants_connect_settings_phone ON merchants_connect_settings(phone_number_id);

ALTER TABLE merchant_knowledge RENAME TO merchants_assistant_knowledge;
ALTER TABLE merchants_assistant_knowledge RENAME COLUMN company_id TO merchant_id;
ALTER TABLE merchants_assistant_knowledge ADD COLUMN storefront_url TEXT;
ALTER TABLE merchants_assistant_knowledge ADD COLUMN app_download_url TEXT;
ALTER TABLE merchants_assistant_knowledge ADD COLUMN custom_prompt TEXT NOT NULL DEFAULT '';

ALTER TABLE whatsapp_conversations RENAME TO assistant_conversations_legacy;
CREATE TABLE assistant_conversations (
  id TEXT PRIMARY KEY,
  merchant_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
  customer_phone TEXT,
  channel TEXT NOT NULL CHECK(channel IN ('app_chat','whatsapp')),
  conversation_key TEXT NOT NULL,
  screen_context TEXT,
  last_message TEXT,
  status TEXT NOT NULL DEFAULT 'bot_handling' CHECK(status IN ('bot_handling','human_needed','closed')),
  message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count>=0),
  last_message_at TEXT,
  last_inbound_at TEXT,
  last_outbound_at TEXT,
  last_event_id TEXT,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(merchant_id,channel,conversation_key),
  UNIQUE(merchant_id,last_event_id)
);
INSERT INTO assistant_conversations
  (id,merchant_id,customer_phone,channel,conversation_key,status,message_count,last_message_at,last_inbound_at,last_outbound_at,last_event_id,metadata_json,created_at,updated_at)
SELECT id,company_id,customer_phone,'whatsapp',conversation_key,
       CASE status WHEN 'handoff' THEN 'human_needed' WHEN 'closed' THEN 'closed' ELSE 'bot_handling' END,
       message_count,last_message_at,last_inbound_at,last_outbound_at,last_event_id,metadata_json,created_at,updated_at
FROM assistant_conversations_legacy;
DROP TABLE assistant_conversations_legacy;
CREATE INDEX idx_assistant_conversations_merchant ON assistant_conversations(merchant_id,updated_at DESC);
CREATE INDEX idx_assistant_conversations_customer ON assistant_conversations(merchant_id,customer_id,updated_at DESC);
CREATE INDEX idx_assistant_conversations_phone ON assistant_conversations(merchant_id,customer_phone,updated_at DESC);
CREATE TABLE assistant_conversation_events (
  merchant_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(merchant_id,event_id)
);
`;
