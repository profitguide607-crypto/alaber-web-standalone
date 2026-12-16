export const assistantScreenPermissionsMigration = `
INSERT OR IGNORE INTO permissions(id,code,description) VALUES
 ('perm-screen-assistant','screen:assistant','استخدام المساعد الذكي'),
 ('perm-screen-chat','screen:chat','استخدام الدردشة');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r CROSS JOIN permissions p
 WHERE r.code='admin' AND p.code IN ('screen:assistant','screen:chat');
`;
