export const screenPermissionsMigration = `
INSERT OR IGNORE INTO permissions(id,code,description) VALUES
 ('perm-screen-catalog','screen:catalog','إظهار شاشة المتجر والكتالوج'),
 ('perm-screen-cart','screen:cart','إظهار شاشة السلة'),
 ('perm-screen-orders','screen:orders','إظهار شاشة الطلبات'),
 ('perm-screen-notifications','screen:notifications','إظهار صندوق الإشعارات'),
 ('perm-screen-account','screen:account','إظهار شاشة الحساب'),
 ('perm-screen-accounting','screen:accounting','إظهار شاشات المحاسبة'),
 ('perm-screen-payments','screen:payments','إظهار شاشات الدفع والتحصيل'),
 ('perm-screen-inventory','screen:inventory','إظهار شاشات المخزون'),
 ('perm-screen-purchasing','screen:purchasing','إظهار شاشات المشتريات'),
 ('perm-screen-reports','screen:reports','إظهار شاشات التقارير'),
 ('perm-screen-marketplace','screen:marketplace','إظهار شاشات السوق والمصادر'),
 ('perm-screen-company-settings','screen:company-settings','إظهار إعدادات الشركة'),
 ('perm-screen-permissions','screen:permissions','إظهار إدارة المستخدمين والصلاحيات'),
 ('perm-screen-customer-credit','screen:customer-credit','إظهار طلبات ائتمان العملاء'),
 ('perm-screen-order-management','screen:order-management','إظهار إدارة حالات الطلبات'),
 ('perm-screen-approvals','screen:approvals','إظهار شاشات الاعتماد'),
 ('perm-screen-commissions','screen:commissions','إظهار إدارة العمولات');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT ur.role_id,p.id FROM role_permissions ur JOIN permissions domain ON domain.id=ur.permission_id
JOIN permissions p ON p.code = CASE domain.code
 WHEN 'catalog:read' THEN 'screen:catalog'
 WHEN 'catalog:write' THEN 'screen:catalog'
 WHEN 'orders:read' THEN 'screen:orders'
 WHEN 'orders:write' THEN 'screen:order-management'
 WHEN 'accounting:read' THEN 'screen:accounting'
 WHEN 'accounting:write' THEN 'screen:accounting'
 WHEN 'payments:write' THEN 'screen:payments'
 WHEN 'inventory:write' THEN 'screen:inventory'
 WHEN 'purchasing:write' THEN 'screen:purchasing'
 WHEN 'reports:read' THEN 'screen:reports'
 WHEN 'marketplace:manage' THEN 'screen:marketplace'
 WHEN 'marketplace:approve' THEN 'screen:approvals'
 WHEN 'commissions:manage' THEN 'screen:commissions'
 WHEN 'companies:manage' THEN 'screen:company-settings'
 WHEN 'users:manage' THEN 'screen:permissions'
 WHEN 'customers:credit:apply' THEN 'screen:customer-credit'
 ELSE NULL END;
INSERT OR IGNORE INTO role_permissions(role_id,permission_id)
SELECT ur.role_id,p.id FROM role_permissions ur JOIN permissions domain ON domain.id=ur.permission_id
JOIN permissions p ON p.code IN ('screen:cart','screen:notifications','screen:account')
WHERE domain.code IN ('catalog:read','orders:read','orders:write','accounting:read','accounting:write','payments:write','inventory:write','purchasing:write','reports:read','marketplace:manage','companies:manage','users:manage');
`;
