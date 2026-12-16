export const chatLocalMigration = `
CREATE TABLE chat_local_otp(id TEXT PRIMARY KEY,company_id TEXT NOT NULL,phone_hash TEXT NOT NULL,phone_cipher TEXT NOT NULL,name TEXT NOT NULL,device_hash TEXT NOT NULL,code_cipher TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,consumed INTEGER NOT NULL DEFAULT 0);
CREATE INDEX chat_local_otp_rate ON chat_local_otp(company_id,phone_hash,expires_at);
CREATE TABLE chat_local_sessions(id TEXT PRIMARY KEY,company_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),token_hash TEXT NOT NULL UNIQUE,device_hash TEXT NOT NULL,expires_at INTEGER NOT NULL,revoked INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL);
CREATE TABLE chat_identity_links(company_id TEXT NOT NULL,guest_user_id TEXT NOT NULL,permanent_user_id TEXT NOT NULL,order_id TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(company_id,guest_user_id));
CREATE TABLE chat_local_objects(id TEXT PRIMARY KEY,company_id TEXT NOT NULL,room_id TEXT NOT NULL,uploader_id TEXT NOT NULL,key TEXT NOT NULL UNIQUE,mime TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,created_at INTEGER NOT NULL);
CREATE TABLE chat_retention(company_id TEXT PRIMARY KEY,minimum_years INTEGER NOT NULL DEFAULT 5 CHECK(minimum_years>=5));
CREATE TABLE chat_store_faq(company_id TEXT PRIMARY KEY,settings_json TEXT NOT NULL,updated_by TEXT NOT NULL,updated_at INTEGER NOT NULL);
CREATE TABLE chat_flow_sessions(company_id TEXT NOT NULL,user_id TEXT NOT NULL,room_id TEXT NOT NULL,state_json TEXT NOT NULL,PRIMARY KEY(company_id,user_id,room_id));
CREATE TABLE chat_group_roles(room_id TEXT NOT NULL,user_id TEXT NOT NULL,role TEXT NOT NULL CHECK(role IN('owner','moderator','member')),PRIMARY KEY(room_id,user_id));
CREATE TABLE chat_auto_replies(room_id TEXT NOT NULL,kind TEXT NOT NULL,message_id TEXT NOT NULL,PRIMARY KEY(room_id,kind));
INSERT OR IGNORE INTO roles(id,code,name,is_system) VALUES('role-chat-guest','chat_guest','زائر محادثة',1);
INSERT OR IGNORE INTO role_permissions(role_id,permission_id) SELECT 'role-chat-guest',id FROM permissions WHERE code='catalog:read';
`;
