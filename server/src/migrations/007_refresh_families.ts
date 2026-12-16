export const refreshFamiliesMigration = `
ALTER TABLE refresh_sessions ADD COLUMN family_id TEXT;
UPDATE refresh_sessions SET family_id=id WHERE family_id IS NULL;
CREATE INDEX idx_refresh_sessions_family ON refresh_sessions(family_id,revoked_at);
`;
