export const companyScopedRolesMigration = `
CREATE TABLE user_company_roles (
  user_id TEXT NOT NULL,
  company_id TEXT NOT NULL,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(user_id,company_id,role_id),
  FOREIGN KEY(user_id,company_id) REFERENCES user_company_access(user_id,company_id) ON DELETE CASCADE
);
CREATE INDEX idx_user_company_roles_company_role ON user_company_roles(company_id,role_id,user_id);
INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by,granted_at)
SELECT ur.user_id,a.company_id,ur.role_id,ur.granted_by,ur.granted_at
FROM user_roles ur JOIN user_company_access a ON a.user_id=ur.user_id;
INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
SELECT lower(hex(randomblob(16))),ur.granted_by,'identity.role_scope_migrated','user',ur.user_id,
  json_object('companyId',a.company_id,'roleCode',r.code,'result','backfilled')
FROM user_roles ur JOIN user_company_access a ON a.user_id=ur.user_id
JOIN roles r ON r.id=ur.role_id;
DROP TABLE user_roles;
`;
