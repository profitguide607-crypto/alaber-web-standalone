export const devicePairingMigration = `
CREATE TABLE device_pairing_tickets (
 id TEXT PRIMARY KEY,token_hash TEXT NOT NULL UNIQUE,
 program_id TEXT NOT NULL REFERENCES program_coordinators(program_id),
 company_id TEXT NOT NULL REFERENCES companies(id),
 target_user_id TEXT NOT NULL REFERENCES users(id),
 role TEXT NOT NULL CHECK(role IN ('terminal','customer_web','employee_web')),
 created_by TEXT NOT NULL REFERENCES users(id),expires_at TEXT NOT NULL,
 consumed_at TEXT,revoked_at TEXT,created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE paired_device_credentials (
 program_id TEXT NOT NULL,device_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),
 company_id TEXT NOT NULL REFERENCES companies(id),token_hash TEXT NOT NULL UNIQUE,
 created_by TEXT NOT NULL REFERENCES users(id),revoked_at TEXT,
 created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 PRIMARY KEY(program_id,device_id),
 FOREIGN KEY(program_id,device_id) REFERENCES program_devices(program_id,device_id)
);
CREATE INDEX device_pairing_ticket_scope ON device_pairing_tickets(company_id,target_user_id,expires_at);
`;
