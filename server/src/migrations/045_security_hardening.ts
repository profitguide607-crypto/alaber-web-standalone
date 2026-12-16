export const securityHardeningMigration = `
ALTER TABLE program_coordinators ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE RESTRICT;
UPDATE program_coordinators
SET company_id=(SELECT d.company_id FROM program_devices d
  WHERE d.program_id=program_coordinators.program_id
    AND d.device_id=program_coordinators.main_device_id)
WHERE company_id IS NULL;
CREATE INDEX idx_program_coordinators_company ON program_coordinators(company_id,program_id);
CREATE INDEX idx_sync_events_entity_version ON sync_events(entity_type,entity_id,version);
CREATE INDEX idx_purchase_return_lines_variant ON purchase_return_lines(return_id,variant_id);
`;
