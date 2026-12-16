// Additive source only. A missing receipt is never proof of non-execution.
export const commandDecisionsMigration = `
CREATE TABLE command_decisions (
 company_id TEXT NOT NULL REFERENCES companies(id),actor_id TEXT NOT NULL REFERENCES users(id),
 family TEXT NOT NULL CHECK(family IN ('shipping','aftercare')),resource_id TEXT NOT NULL,
 action TEXT NOT NULL,command_key TEXT NOT NULL,legacy_scope TEXT NOT NULL,
 protocol TEXT NOT NULL CHECK(protocol='command-decision-v1'),
 request_hash TEXT NOT NULL CHECK(length(request_hash)=64 AND request_hash NOT GLOB '*[^a-f0-9]*'),
 outcome TEXT NOT NULL CHECK(outcome IN ('applied','rejected')),
 effect_committed INTEGER NOT NULL CHECK(effect_committed IN (0,1)),
 result_json TEXT,status_code INTEGER NOT NULL CHECK(status_code BETWEEN 200 AND 599),
 error_code TEXT,created_at TEXT NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 PRIMARY KEY(company_id,actor_id,family,resource_id,action,command_key),
 UNIQUE(company_id,actor_id,family,command_key),
 CHECK((outcome='applied' AND effect_committed=1 AND result_json IS NOT NULL AND error_code IS NULL AND status_code=200)
 OR (outcome='rejected' AND effect_committed=0 AND result_json IS NULL AND error_code IS NOT NULL AND status_code IN (400,404,409)))
);
CREATE TRIGGER command_rejection_requires_no_legacy_effect BEFORE INSERT ON command_decisions
WHEN NEW.outcome='rejected' AND EXISTS(SELECT 1 FROM idempotency_records r WHERE r.scope=NEW.legacy_scope AND r.idempotency_key=NEW.command_key)
BEGIN SELECT RAISE(ABORT,'legacy effect evidence cannot become a negative receipt'); END;
CREATE TRIGGER command_rejected_key_blocks_legacy_effect BEFORE INSERT ON idempotency_records
WHEN EXISTS(SELECT 1 FROM command_decisions d WHERE d.legacy_scope=NEW.scope AND d.command_key=NEW.idempotency_key AND d.outcome='rejected')
BEGIN SELECT RAISE(ABORT,'terminally rejected command key cannot execute through legacy replay'); END;
CREATE TRIGGER command_decision_no_update BEFORE UPDATE ON command_decisions BEGIN SELECT RAISE(ABORT,'command decision is immutable'); END;
CREATE TRIGGER command_decision_no_delete BEFORE DELETE ON command_decisions BEGIN SELECT RAISE(ABORT,'command decision cannot be deleted'); END;
CREATE TRIGGER payment_provider_event_no_update BEFORE UPDATE ON payment_provider_events BEGIN SELECT RAISE(ABORT,'provider event evidence is immutable'); END;
CREATE TRIGGER payment_provider_event_no_delete BEFORE DELETE ON payment_provider_events BEGIN SELECT RAISE(ABORT,'provider event evidence cannot be deleted'); END;
`;
