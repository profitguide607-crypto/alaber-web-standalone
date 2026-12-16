export const orderReadPermissionMigration = `
INSERT INTO permissions(id,code,description)
VALUES('perm-orders-read-any','orders:read:any','قراءة طلبات جميع العملاء');
INSERT INTO role_permissions(role_id,permission_id) VALUES
 ('role-order-manager','perm-orders-read-any'),
 ('role-admin','perm-orders-read-any');
`;
