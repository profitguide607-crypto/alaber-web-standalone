export const paymentDestinationProfilesMigration = `CREATE TABLE payment_destination_profiles (
    company_id TEXT NOT NULL REFERENCES companies(id),
    destination_kind TEXT NOT NULL CHECK(destination_kind IN ('bank','wallet')),
    destination_id TEXT NOT NULL,
    profile_json TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    updated_by TEXT NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY(company_id,destination_kind,destination_id)
  );`;
