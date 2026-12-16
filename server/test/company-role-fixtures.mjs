export function grantCompanyRole(db,userId,roleId,companyId='company-1') {
  db.prepare(`INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,?) ON CONFLICT DO NOTHING`).run(userId,companyId);
  db.prepare(`INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?) ON CONFLICT DO NOTHING`)
    .run(userId,companyId,roleId);
}
