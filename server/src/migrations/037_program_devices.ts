export const programDevicesMigration = `
CREATE TABLE program_coordinators (
  program_id TEXT PRIMARY KEY,
  main_device_id TEXT NOT NULL,
  cloud_api_base_url TEXT,
  cloud_config_json TEXT NOT NULL DEFAULT '{}',
  config_revision INTEGER NOT NULL DEFAULT 0 CHECK(config_revision >= 0),
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE program_devices (
  program_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('main_server','terminal','customer_web','employee_web')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended','revoked')),
  main_device_id TEXT,
  company_id TEXT,
  registered_by TEXT NOT NULL,
  last_seen_at TEXT,
  last_seen_link TEXT,
  config_revision INTEGER NOT NULL DEFAULT 0 CHECK(config_revision >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(program_id, device_id),
  FOREIGN KEY(program_id) REFERENCES program_coordinators(program_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX idx_program_devices_active_main ON program_devices(program_id)
  WHERE role='main_server' AND status='active';
CREATE INDEX idx_program_devices_status_seen ON program_devices(program_id,status,last_seen_at);
CREATE INDEX idx_program_devices_company ON program_devices(program_id,company_id,status);
`;
