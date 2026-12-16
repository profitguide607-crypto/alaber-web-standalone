import { nativeCompanyRoles } from './native-company-role';
import { DatabaseSync } from 'node:sqlite';

type CompanyUserRow = {
  id: string;
  email: string;
  display_name: string;
  status: string;
  granted_at: string;
  role_code: string | null;
  role_id: string | null;
  permission_code: string | null;
};

export function listCompanyUsers(db: DatabaseSync, companyId: string) {
  const rows = db.prepare(`SELECT u.id,u.email,u.display_name,u.status,a.granted_at,
      r.code AS role_code,r.id AS role_id,p.code AS permission_code
    FROM user_company_access a JOIN users u ON u.id=a.user_id
    JOIN companies c ON c.id=a.company_id AND c.is_active=1
    LEFT JOIN user_company_roles ur ON ur.user_id=u.id AND ur.company_id=a.company_id
    LEFT JOIN roles r ON r.id=ur.role_id
    LEFT JOIN role_permissions rp ON rp.role_id=r.id
    LEFT JOIN permissions p ON p.id=rp.permission_id
    WHERE a.company_id=?
    ORDER BY u.id,r.code,p.code`).all(companyId) as CompanyUserRow[];
  const imported = nativeCompanyRoles(db, companyId);
  const members = new Map<string, {
    id: string; email: string; displayName: string; status: string;
    membershipGrantedAt: string; roles: Set<string>; permissions: Set<string>;
  }>();
  for (const row of rows) {
    if (row.status !== 'active') {
      const original = row.role_code ? imported.get(row.role_code) : undefined;
      if (!original || original.userId !== row.id || original.id !== row.role_id) continue;
    }
    let member = members.get(row.id);
    if (!member) {
      member = { id: row.id, email: row.email, displayName: row.display_name,
        status: row.status, membershipGrantedAt: row.granted_at,
        roles: new Set(), permissions: new Set() };
      members.set(row.id, member);
    }
    if (row.role_code) member.roles.add(row.role_code);
    if (row.permission_code) member.permissions.add(row.permission_code);
  }
  return [...members.values()].map(({ roles, permissions, ...member }) => ({
    ...member, roles: [...roles].sort(), permissions: [...permissions].sort(),
  }));
}
