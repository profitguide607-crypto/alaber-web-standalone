export const doubleEntryMigration = `
CREATE TABLE document_sequences (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_type TEXT NOT NULL CHECK(document_type IN ('journal','invoice','receipt','stock')),
  period_key TEXT NOT NULL,
  last_value INTEGER NOT NULL DEFAULT 0 CHECK(last_value>=0),
  PRIMARY KEY(company_id,document_type,period_key)
);
CREATE TABLE journal_entries (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  entry_number TEXT NOT NULL,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  occurred_at TEXT NOT NULL,
  description TEXT NOT NULL,
  source_type TEXT,
  source_id TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','posted')),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  posted_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  posted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,entry_number), UNIQUE(company_id,source_type,source_id)
);
CREATE TABLE journal_lines (
  id TEXT PRIMARY KEY,
  journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  debit_minor INTEGER NOT NULL DEFAULT 0 CHECK(debit_minor>=0),
  credit_minor INTEGER NOT NULL DEFAULT 0 CHECK(credit_minor>=0),
  CHECK ((debit_minor>0 AND credit_minor=0) OR (credit_minor>0 AND debit_minor=0)),
  FOREIGN KEY(company_id,account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_journal_company_date ON journal_entries(company_id,status,occurred_at);
CREATE INDEX idx_journal_lines_account ON journal_lines(company_id,account_id,journal_entry_id);
CREATE TRIGGER journal_entry_insert_draft BEFORE INSERT ON journal_entries
WHEN NEW.status<>'draft'
BEGIN SELECT RAISE(ABORT,'journal entries must be created as draft'); END;
CREATE TRIGGER journal_entry_update_posted BEFORE UPDATE ON journal_entries
WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted journal entries are immutable; create a reversal'); END;
CREATE TRIGGER journal_entry_delete_posted BEFORE DELETE ON journal_entries
WHEN OLD.status='posted'
BEGIN SELECT RAISE(ABORT,'posted journal entries cannot be deleted'); END;
CREATE TRIGGER journal_lines_insert_draft BEFORE INSERT ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=NEW.journal_entry_id)<>'draft'
  OR (SELECT company_id FROM journal_entries WHERE id=NEW.journal_entry_id)<>NEW.company_id
BEGIN SELECT RAISE(ABORT,'journal lines require a matching draft entry'); END;
CREATE TRIGGER journal_lines_update_posted BEFORE UPDATE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=OLD.journal_entry_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'posted journal lines are immutable'); END;
CREATE TRIGGER journal_lines_delete_posted BEFORE DELETE ON journal_lines
WHEN (SELECT status FROM journal_entries WHERE id=OLD.journal_entry_id)<>'draft'
BEGIN SELECT RAISE(ABORT,'posted journal lines are immutable'); END;
CREATE TRIGGER journal_post_validate BEFORE UPDATE OF status ON journal_entries
WHEN OLD.status='draft' AND NEW.status='posted'
BEGIN
  SELECT CASE WHEN (SELECT functional_currency FROM companies WHERE id=NEW.company_id) IS NULL
    OR NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
    THEN RAISE(ABORT,'company functional currency must be configured and match journal') END;
  SELECT CASE WHEN (SELECT count(*) FROM journal_lines WHERE journal_entry_id=NEW.id)<2
    THEN RAISE(ABORT,'a journal entry requires at least two lines') END;
  SELECT CASE WHEN (SELECT COALESCE(sum(debit_minor),0) FROM journal_lines WHERE journal_entry_id=NEW.id)
      <> (SELECT COALESCE(sum(credit_minor),0) FROM journal_lines WHERE journal_entry_id=NEW.id)
    OR (SELECT COALESCE(sum(debit_minor),0) FROM journal_lines WHERE journal_entry_id=NEW.id)=0
    THEN RAISE(ABORT,'journal entry must balance with a positive total') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM journal_lines l JOIN accounts a ON a.id=l.account_id AND a.company_id=l.company_id
    WHERE l.journal_entry_id=NEW.id AND (a.is_active<>1 OR a.is_posting<>1)
  ) THEN RAISE(ABORT,'journal account is inactive or non-posting') END;
  SELECT CASE WHEN EXISTS(
    SELECT 1 FROM fiscal_periods p WHERE p.company_id=NEW.company_id AND p.status='closed'
      AND date(NEW.occurred_at) BETWEEN p.starts_on AND p.ends_on
  ) THEN RAISE(ABORT,'accounting period is closed') END;
END;
CREATE TABLE journal_reversals (
  original_entry_id TEXT PRIMARY KEY REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversal_entry_id TEXT NOT NULL UNIQUE REFERENCES journal_entries(id) ON DELETE RESTRICT,
  reversed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK(original_entry_id<>reversal_entry_id)
);
CREATE TRIGGER reversal_validate BEFORE INSERT ON journal_reversals
WHEN NOT EXISTS(SELECT 1 FROM journal_entries o JOIN journal_entries r ON r.id=NEW.reversal_entry_id
  WHERE o.id=NEW.original_entry_id AND o.status='posted' AND r.status='posted'
    AND o.company_id=r.company_id AND o.currency=r.currency)
  OR EXISTS(SELECT 1 FROM journal_reversals WHERE original_entry_id=NEW.original_entry_id)
BEGIN SELECT RAISE(ABORT,'reversal must reference one posted entry and be unique'); END;
CREATE TRIGGER journal_reversal_no_update BEFORE UPDATE ON journal_reversals
BEGIN SELECT RAISE(ABORT,'journal reversal records are immutable'); END;
CREATE TRIGGER journal_reversal_no_delete BEFORE DELETE ON journal_reversals
BEGIN SELECT RAISE(ABORT,'journal reversal records are immutable'); END;
`;
