export const syncCompanyScopeMigration = `
ALTER TABLE sync_events ADD COLUMN company_id TEXT;
UPDATE sync_events SET company_id=json_extract(payload_json,'$.companyId') WHERE company_id IS NULL;
CREATE INDEX idx_sync_events_company_sequence ON sync_events(company_id, sequence);
ALTER TABLE sync_push_idempotency ADD COLUMN company_id TEXT;
CREATE INDEX idx_sync_push_idempotency_company ON sync_push_idempotency(company_id, user_id, device_id);
ALTER TABLE sync_conflict_resolutions ADD COLUMN company_id TEXT;
CREATE INDEX idx_sync_conflict_resolutions_company ON sync_conflict_resolutions(company_id, user_id);
`;
