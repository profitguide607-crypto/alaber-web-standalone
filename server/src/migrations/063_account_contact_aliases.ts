export const accountContactAliasesMigration = `
CREATE TABLE account_contacts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,
  email TEXT NOT NULL COLLATE NOCASE, phone TEXT,
  duplicate_acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(duplicate_acknowledged IN (0,1))
);
CREATE INDEX idx_account_contacts_email ON account_contacts(email);
CREATE INDEX idx_account_contacts_phone ON account_contacts(phone);
`;
