// Additive, no demo data and no changes to applied migration fingerprints.
export const nativeMessagingMigration = `
CREATE TABLE message_rooms (
 id TEXT PRIMARY KEY,company_id TEXT NOT NULL REFERENCES companies(id),
 title TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('direct','group','support')),
 owner_id TEXT NOT NULL REFERENCES users(id),created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE message_members (
 room_id TEXT NOT NULL REFERENCES message_rooms(id),user_id TEXT NOT NULL REFERENCES users(id),
 state TEXT NOT NULL CHECK(state IN ('active','invited','left')),joined_seq INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(room_id,user_id)
);
CREATE TABLE message_texts (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT NOT NULL UNIQUE,room_id TEXT NOT NULL REFERENCES message_rooms(id),
 company_id TEXT NOT NULL REFERENCES companies(id),sender_id TEXT NOT NULL REFERENCES users(id),
 body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 4000),nonce TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(room_id,sender_id,nonce)
);
CREATE INDEX message_member_inbox ON message_members(user_id,state,room_id);
CREATE INDEX message_room_page ON message_texts(company_id,room_id,seq);
CREATE TABLE support_agents (
 company_id TEXT NOT NULL REFERENCES companies(id),user_id TEXT NOT NULL REFERENCES users(id),
 public_name TEXT NOT NULL,public_phone TEXT NOT NULL DEFAULT '',active INTEGER NOT NULL CHECK(active IN(0,1)),
 updated_by TEXT NOT NULL REFERENCES users(id),PRIMARY KEY(company_id,user_id)
);
CREATE TABLE message_labels (
 company_id TEXT NOT NULL REFERENCES companies(id),room_id TEXT NOT NULL REFERENCES message_rooms(id),
 user_id TEXT NOT NULL REFERENCES users(id),label TEXT NOT NULL,PRIMARY KEY(company_id,room_id,user_id)
);
`;
