// Additive upgrade; 070 and all applied fingerprints remain untouched.
export const chatEngineMigration = `
CREATE TABLE chat_room_context (
 room_id TEXT PRIMARY KEY REFERENCES message_rooms(id),screen_name TEXT NOT NULL DEFAULT '',
 product_id TEXT,merchant_id TEXT NOT NULL REFERENCES companies(id),customer_type TEXT NOT NULL DEFAULT 'customer',
 conversation_type TEXT NOT NULL DEFAULT 'direct'
);
CREATE TABLE chat_message_payloads (
 message_id TEXT PRIMARY KEY REFERENCES message_texts(id),sender_type TEXT NOT NULL CHECK(sender_type IN('customer','admin','assistant')),
 message_type TEXT NOT NULL CHECK(message_type IN('text','image','voice','video','file','product_card','location','contact')),
 media_key TEXT,reply_to_id TEXT REFERENCES message_texts(id),forwarded_from_id TEXT REFERENCES message_texts(id),
 payload_json TEXT NOT NULL DEFAULT '{}',is_archived INTEGER NOT NULL DEFAULT 1 CHECK(is_archived=1),is_deleted INTEGER NOT NULL DEFAULT 0 CHECK(is_deleted=0)
);
CREATE TABLE chat_message_recipients (
 message_id TEXT NOT NULL REFERENCES message_texts(id),receiver_id TEXT NOT NULL REFERENCES users(id),
 delivered_at TEXT,read_at TEXT,PRIMARY KEY(message_id,receiver_id),CHECK(read_at IS NULL OR delivered_at IS NOT NULL)
);
CREATE TABLE chat_reactions (
 id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES message_texts(id),user_id TEXT NOT NULL REFERENCES users(id),
 emoji TEXT NOT NULL,created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),UNIQUE(message_id,user_id,emoji)
);
CREATE TABLE chat_user_preferences (
 company_id TEXT NOT NULL REFERENCES companies(id),user_id TEXT NOT NULL REFERENCES users(id),room_id TEXT NOT NULL DEFAULT '',
 theme TEXT NOT NULL DEFAULT 'rose',muted INTEGER NOT NULL DEFAULT 0 CHECK(muted IN(0,1)),sound INTEGER NOT NULL DEFAULT 1 CHECK(sound IN(0,1)),
 pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN(0,1)),archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN(0,1)),
 hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN(0,1)),PRIMARY KEY(company_id,user_id,room_id)
);
CREATE TABLE chat_audit (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,company_id TEXT NOT NULL,actor_id TEXT NOT NULL,
 action TEXT NOT NULL,subject_id TEXT NOT NULL,details_json TEXT NOT NULL DEFAULT '{}',previous_hash TEXT NOT NULL,entry_hash TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE chat_uploads (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL,room_id TEXT NOT NULL REFERENCES message_rooms(id),uploader_id TEXT NOT NULL,
 object_key TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,size INTEGER NOT NULL CHECK(size>0),sha256 TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','verified','rejected')),created_at INTEGER NOT NULL
);
CREATE TABLE chat_contacts (
 company_id TEXT NOT NULL,user_id TEXT NOT NULL,contact_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('invited','accepted')),
 PRIMARY KEY(company_id,user_id,contact_id),CHECK(user_id<>contact_id)
);
CREATE TABLE chat_customers_identity (
 merchant_id TEXT NOT NULL REFERENCES companies(id),phone_number TEXT NOT NULL,full_name TEXT NOT NULL,
 guest_customer_id TEXT NOT NULL UNIQUE,user_id TEXT REFERENCES users(id),verified_at TEXT NOT NULL,
 is_registered INTEGER NOT NULL DEFAULT 0 CHECK(is_registered IN(0,1)),is_upgraded_to_customer INTEGER NOT NULL DEFAULT 0 CHECK(is_upgraded_to_customer IN(0,1)),
 first_chat_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),total_orders INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(merchant_id,phone_number)
);
CREATE TABLE chat_notification_outbox (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL,room_id TEXT NOT NULL,message_id TEXT NOT NULL,receiver_id TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','sent','suppressed')),created_at INTEGER NOT NULL,
 UNIQUE(message_id,receiver_id)
);
CREATE TABLE chat_business_settings (
 company_id TEXT PRIMARY KEY REFERENCES companies(id),greeting TEXT NOT NULL DEFAULT '',away TEXT NOT NULL DEFAULT '',
 timezone TEXT NOT NULL DEFAULT 'UTC',opening_hour INTEGER NOT NULL DEFAULT 0 CHECK(opening_hour BETWEEN 0 AND 23),
 closing_hour INTEGER NOT NULL DEFAULT 23 CHECK(closing_hour BETWEEN 0 AND 23),quick_replies_json TEXT NOT NULL DEFAULT '{}',
 updated_by TEXT NOT NULL REFERENCES users(id)
);
CREATE TABLE chat_backup_runs (id TEXT PRIMARY KEY,object_key TEXT NOT NULL,sha256 TEXT NOT NULL,completed_at INTEGER NOT NULL);
CREATE INDEX chat_outbox_pending ON chat_notification_outbox(state,created_at);
CREATE INDEX chat_recipient_unread ON chat_message_recipients(receiver_id,read_at,message_id);
CREATE INDEX chat_audit_scope ON chat_audit(company_id,seq);
CREATE VIEW chat_messages AS SELECT t.id,t.room_id AS conversation_id,t.sender_id,
 COALESCE(p.sender_type,'customer') AS sender_type,COALESCE(p.message_type,'text') AS message_type,t.body AS content_text,
 p.media_key AS media_url,p.reply_to_id,t.created_at AS timestamp,t.created_at,
 1 AS is_archived,0 AS is_deleted,
 CASE WHEN EXISTS(SELECT 1 FROM chat_message_recipients r WHERE r.message_id=t.id)
 AND NOT EXISTS(SELECT 1 FROM chat_message_recipients r WHERE r.message_id=t.id AND r.read_at IS NULL) THEN 'read'
 WHEN EXISTS(SELECT 1 FROM chat_message_recipients r WHERE r.message_id=t.id)
 AND NOT EXISTS(SELECT 1 FROM chat_message_recipients r WHERE r.message_id=t.id AND r.delivered_at IS NULL) THEN 'delivered' ELSE 'sent' END AS status
 FROM message_texts t LEFT JOIN chat_message_payloads p ON p.message_id=t.id;
CREATE VIEW chat_conversations AS SELECT r.id,COALESCE(c.conversation_type,r.kind) AS type,r.company_id AS merchant_id,
 (SELECT json_group_array(m.user_id) FROM message_members m WHERE m.room_id=r.id) AS participants,
 r.created_at FROM message_rooms r LEFT JOIN chat_room_context c ON c.room_id=r.id;
CREATE TRIGGER chat_text_no_update BEFORE UPDATE ON message_texts BEGIN SELECT RAISE(ABORT,'chat_record_immutable');END;
CREATE TRIGGER chat_text_no_delete BEFORE DELETE ON message_texts BEGIN SELECT RAISE(ABORT,'chat_record_immutable');END;
CREATE TRIGGER chat_payload_no_update BEFORE UPDATE ON chat_message_payloads BEGIN SELECT RAISE(ABORT,'chat_record_immutable');END;
CREATE TRIGGER chat_payload_no_delete BEFORE DELETE ON chat_message_payloads BEGIN SELECT RAISE(ABORT,'chat_record_immutable');END;
CREATE TRIGGER chat_audit_no_update BEFORE UPDATE ON chat_audit BEGIN SELECT RAISE(ABORT,'chat_audit_immutable');END;
CREATE TRIGGER chat_audit_no_delete BEFORE DELETE ON chat_audit BEGIN SELECT RAISE(ABORT,'chat_audit_immutable');END;
CREATE TRIGGER chat_receipt_monotonic BEFORE UPDATE ON chat_message_recipients
 WHEN (OLD.delivered_at IS NOT NULL AND NEW.delivered_at IS NOT OLD.delivered_at)
 OR (OLD.read_at IS NOT NULL AND NEW.read_at IS NOT OLD.read_at)
 BEGIN SELECT RAISE(ABORT,'chat_receipt_monotonic');END;
CREATE TRIGGER chat_phone_immutable BEFORE UPDATE OF phone_number ON chat_customers_identity
 BEGIN SELECT RAISE(ABORT,'chat_phone_change_requires_admin_review');END;
`;
