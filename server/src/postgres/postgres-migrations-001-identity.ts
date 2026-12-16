export const postgresIdentityMigration = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  phone TEXT UNIQUE,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','suspended','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX uq_users_email_nocase ON users (lower(email));
CREATE TABLE roles (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  is_system INTEGER NOT NULL DEFAULT 0 CHECK (is_system IN (0,1))
);
CREATE TABLE permissions (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL
);
CREATE TABLE user_roles (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, role_id)
);
CREATE TABLE role_permissions (
  role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id TEXT NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);
CREATE INDEX idx_users_status ON users(status);
INSERT INTO roles(id,code,name,is_system) VALUES
 ('role-customer','customer','عميل',1),
 ('role-catalog-manager','catalog_manager','مدير الكتالوج',1),
 ('role-order-manager','order_manager','مدير الطلبات',1),
 ('role-admin','admin','مدير النظام',1);
INSERT INTO permissions(id,code,description) VALUES
 ('perm-catalog-read','catalog:read','عرض الكتالوج'),
 ('perm-catalog-write','catalog:write','إدارة الكتالوج'),
 ('perm-orders-read','orders:read','عرض الطلبات'),
 ('perm-orders-write','orders:write','إدارة الطلبات'),
 ('perm-users-manage','users:manage','إدارة المستخدمين والأدوار');
INSERT INTO role_permissions(role_id,permission_id) VALUES
 ('role-customer','perm-catalog-read'),
 ('role-customer','perm-orders-read'),
 ('role-catalog-manager','perm-catalog-read'),
 ('role-catalog-manager','perm-catalog-write'),
 ('role-order-manager','perm-orders-read'),
 ('role-order-manager','perm-orders-write'),
 ('role-admin','perm-catalog-read'),
 ('role-admin','perm-catalog-write'),
 ('role-admin','perm-orders-read'),
 ('role-admin','perm-orders-write'),
 ('role-admin','perm-users-manage');
`;
