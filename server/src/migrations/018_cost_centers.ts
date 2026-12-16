export const costCentersMigration = `
CREATE TABLE cost_centers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code TEXT NOT NULL CHECK(length(code) BETWEEN 2 AND 32),
  name_ar TEXT NOT NULL CHECK(length(name_ar) BETWEEN 2 AND 120),
  name_en TEXT NOT NULL CHECK(length(name_en) BETWEEN 2 AND 120),
  center_type TEXT NOT NULL CHECK(center_type IN ('branch','department','project','other')),
  parent_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,id), UNIQUE(company_id,code),
  FOREIGN KEY(company_id,parent_id) REFERENCES cost_centers(company_id,id) ON DELETE RESTRICT,
  CHECK(parent_id IS NULL OR parent_id<>id)
);
CREATE INDEX idx_cost_centers_company_parent ON cost_centers(company_id,parent_id,is_active);
CREATE TABLE cost_center_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL,
  cost_center_id TEXT NOT NULL,
  granted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(user_id,cost_center_id),
  FOREIGN KEY(company_id,cost_center_id) REFERENCES cost_centers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(user_id,company_id) REFERENCES user_company_access(user_id,company_id) ON DELETE CASCADE
);
CREATE INDEX idx_cost_center_access_user_company ON cost_center_access(user_id,company_id);
ALTER TABLE journal_lines ADD COLUMN cost_center_id TEXT REFERENCES cost_centers(id) ON DELETE RESTRICT;
ALTER TABLE warehouses ADD COLUMN cost_center_id TEXT REFERENCES cost_centers(id) ON DELETE RESTRICT;
CREATE INDEX idx_journal_lines_cost_center ON journal_lines(company_id,cost_center_id,journal_entry_id);
CREATE TRIGGER cost_center_parent_insert_validate BEFORE INSERT ON cost_centers
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers p WHERE p.id=NEW.parent_id
  AND p.company_id=NEW.company_id AND p.is_active=1)
BEGIN SELECT RAISE(ABORT,'cost center parent must be active and belong to the same company'); END;
CREATE TRIGGER cost_center_parent_update_validate BEFORE UPDATE OF parent_id,company_id ON cost_centers
WHEN NEW.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers p WHERE p.id=NEW.parent_id
  AND p.company_id=NEW.company_id AND p.is_active=1)
BEGIN SELECT RAISE(ABORT,'cost center parent must be active and belong to the same company'); END;
CREATE TRIGGER cost_center_immutable_identity BEFORE UPDATE OF company_id,code,center_type,parent_id ON cost_centers
WHEN OLD.company_id<>NEW.company_id OR OLD.code<>NEW.code OR OLD.center_type<>NEW.center_type OR OLD.parent_id IS NOT NEW.parent_id
BEGIN SELECT RAISE(ABORT,'cost center identity and hierarchy are immutable'); END;
CREATE TRIGGER cost_center_no_delete BEFORE DELETE ON cost_centers
BEGIN SELECT RAISE(ABORT,'cost centers are retained for audit; deactivate instead'); END;
CREATE TRIGGER journal_line_cost_center_validate BEFORE INSERT ON journal_lines
WHEN NEW.cost_center_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers c WHERE c.id=NEW.cost_center_id
  AND c.company_id=NEW.company_id AND c.is_active=1)
BEGIN SELECT RAISE(ABORT,'journal line cost center must be active and belong to the same company'); END;
CREATE TRIGGER journal_line_cost_center_update_validate BEFORE UPDATE OF cost_center_id,company_id ON journal_lines
WHEN NEW.cost_center_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers c WHERE c.id=NEW.cost_center_id
  AND c.company_id=NEW.company_id AND c.is_active=1)
BEGIN SELECT RAISE(ABORT,'journal line cost center must be active and belong to the same company'); END;
CREATE TRIGGER warehouse_cost_center_validate BEFORE INSERT ON warehouses
WHEN NEW.cost_center_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers c WHERE c.id=NEW.cost_center_id
  AND c.company_id=NEW.company_id AND c.center_type='branch' AND c.is_active=1)
BEGIN SELECT RAISE(ABORT,'warehouse must use an active branch cost center from the same company'); END;
CREATE TRIGGER warehouse_cost_center_update_validate BEFORE UPDATE OF cost_center_id,company_id ON warehouses
WHEN NEW.cost_center_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM cost_centers c WHERE c.id=NEW.cost_center_id
  AND c.company_id=NEW.company_id AND c.center_type='branch' AND c.is_active=1)
BEGIN SELECT RAISE(ABORT,'warehouse must use an active branch cost center from the same company'); END;
CREATE TRIGGER cost_center_access_validate BEFORE INSERT ON cost_center_access
WHEN NOT EXISTS(SELECT 1 FROM users u JOIN user_company_access a ON a.user_id=u.id
  WHERE u.id=NEW.user_id AND u.status='active' AND a.company_id=NEW.company_id)
  OR NOT EXISTS(SELECT 1 FROM cost_centers c WHERE c.id=NEW.cost_center_id AND c.company_id=NEW.company_id AND c.is_active=1)
BEGIN SELECT RAISE(ABORT,'cost center access requires an active company user and center'); END;
CREATE TRIGGER cost_center_access_immutable_update BEFORE UPDATE ON cost_center_access
BEGIN SELECT RAISE(ABORT,'cost center access grants are immutable'); END;
`;
