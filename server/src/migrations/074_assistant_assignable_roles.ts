export const assistantAssignableRolesMigration = `
INSERT OR IGNORE INTO roles(id,code,name,is_system) VALUES
 ('role-assistant-user','assistant_user','استخدام المساعد الذكي',1),
 ('role-chat-user','chat_user','استخدام الدردشة',1);
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
 SELECT r.id,p.id FROM roles r JOIN permissions p
 ON (r.code='assistant_user' AND p.code='screen:assistant')
 OR (r.code='chat_user' AND p.code='screen:chat');
`;
