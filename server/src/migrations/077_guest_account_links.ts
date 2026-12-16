// Ownership edge only: no second user, customer, token or permission registry.
// Historical orders/customers/authors retain their original identifiers.
export const guestAccountLinksMigration = `
CREATE TABLE guest_account_links (
  guest_session_id TEXT PRIMARY KEY REFERENCES guest_sessions(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id TEXT NOT NULL,
  operation_id TEXT NOT NULL CHECK(length(operation_id) BETWEEN 16 AND 128),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  response_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(user_id,operation_id),
  FOREIGN KEY(company_id,warehouse_id) REFERENCES warehouses(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_guest_account_links_owner ON guest_account_links(user_id,company_id,warehouse_id);
CREATE TRIGGER guest_account_link_scope BEFORE INSERT ON guest_account_links
WHEN NOT EXISTS(SELECT 1 FROM guest_sessions g WHERE g.id=NEW.guest_session_id
  AND g.company_id=NEW.company_id AND g.warehouse_id=NEW.warehouse_id)
BEGIN SELECT RAISE(ABORT,'guest_account_link_scope_mismatch'); END;
CREATE TRIGGER guest_account_link_no_update BEFORE UPDATE ON guest_account_links
BEGIN SELECT RAISE(ABORT,'guest_account_link_is_immutable'); END;
CREATE TRIGGER guest_account_link_no_delete BEFORE DELETE ON guest_account_links
BEGIN SELECT RAISE(ABORT,'guest_account_link_is_immutable'); END;
`;
