export const postgresCompaniesAccountsMigration = `
CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  functional_currency TEXT CHECK (functional_currency IS NULL OR functional_currency ~ '^[A-Z]{3}$'),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO companies(id,code,name_ar,name_en) VALUES
 ('company-1','COMPANY1','شركة 1','Company 1'),
 ('company-2','COMPANY2','شركة 2','Company 2');

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  account_type TEXT NOT NULL CHECK (account_type IN ('asset','liability','equity','revenue','expense')),
  normal_balance TEXT NOT NULL CHECK (normal_balance IN ('debit','credit')),
  parent_account_id TEXT,
  system_key TEXT,
  is_posting INTEGER NOT NULL DEFAULT 1 CHECK (is_posting IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  UNIQUE(company_id,id), UNIQUE(company_id,code), UNIQUE(company_id,system_key),
  FOREIGN KEY(company_id,parent_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting) VALUES
 ('company-1:1000','company-1','1000','الأصول','Assets','asset','debit',NULL,'assets',0),
 ('company-1:1100','company-1','1100','النقدية والصندوق','Cash','asset','debit','company-1:1000','cash',1),
 ('company-1:1200','company-1','1200','ذمم العملاء','Trade receivables','asset','debit','company-1:1000','receivables',0),
 ('company-1:1300','company-1','1300','المخزون','Inventory','asset','debit','company-1:1000','inventory',0),
 ('company-1:2000','company-1','2000','الخصوم','Liabilities','liability','credit',NULL,'liabilities',0),
 ('company-1:2100','company-1','2100','ذمم الموردين','Trade payables','liability','credit','company-1:2000','payables',1),
 ('company-1:2200','company-1','2200','أرصدة دائنة مستحقة للعملاء','Customer credit balances','liability','credit','company-1:2000','customer_credits',1),
 ('company-1:3000','company-1','3000','حقوق الملكية','Equity','equity','credit',NULL,'equity',0),
 ('company-1:3100','company-1','3100','رأس المال والأرباح المبقاة','Capital and retained earnings','equity','credit','company-1:3000','capital',1),
 ('company-1:3110','company-1','3110','مقابل الأرصدة الافتتاحية','Opening balance clearing','equity','credit','company-1:3000','opening_balance',1),
 ('company-1:4000','company-1','4000','الإيرادات','Revenue','revenue','credit',NULL,'revenue',0),
 ('company-1:4100','company-1','4100','إيرادات المبيعات','Sales revenue','revenue','credit','company-1:4000','sales',1),
 ('company-1:4200','company-1','4200','مردودات المبيعات','Sales returns','revenue','debit','company-1:4000','sales_returns',1),
 ('company-1:5000','company-1','5000','تكلفة ومصروفات','Costs and expenses','expense','debit',NULL,'expenses',0),
 ('company-1:5100','company-1','5100','تكلفة البضاعة المباعة','Cost of goods sold','expense','debit','company-1:5000','cogs',1),
 ('company-1:5200','company-1','5200','فروقات وتسويات المخزون','Inventory adjustments','expense','debit','company-1:5000','inventory_adjustments',1),
 ('company-2:1000','company-2','1000','الأصول','Assets','asset','debit',NULL,'assets',0),
 ('company-2:1100','company-2','1100','النقدية والصندوق','Cash','asset','debit','company-2:1000','cash',1),
 ('company-2:1200','company-2','1200','ذمم العملاء','Trade receivables','asset','debit','company-2:1000','receivables',0),
 ('company-2:1300','company-2','1300','المخزون','Inventory','asset','debit','company-2:1000','inventory',0),
 ('company-2:2000','company-2','2000','الخصوم','Liabilities','liability','credit',NULL,'liabilities',0),
 ('company-2:2100','company-2','2100','ذمم الموردين','Trade payables','liability','credit','company-2:2000','payables',1),
 ('company-2:2200','company-2','2200','أرصدة دائنة مستحقة للعملاء','Customer credit balances','liability','credit','company-2:2000','customer_credits',1),
 ('company-2:3000','company-2','3000','حقوق الملكية','Equity','equity','credit',NULL,'equity',0),
 ('company-2:3100','company-2','3100','رأس المال والأرباح المبقاة','Capital and retained earnings','equity','credit','company-2:3000','capital',1),
 ('company-2:3110','company-2','3110','مقابل الأرصدة الافتتاحية','Opening balance clearing','equity','credit','company-2:3000','opening_balance',1),
 ('company-2:4000','company-2','4000','الإيرادات','Revenue','revenue','credit',NULL,'revenue',0),
 ('company-2:4100','company-2','4100','إيرادات المبيعات','Sales revenue','revenue','credit','company-2:4000','sales',1),
 ('company-2:4200','company-2','4200','مردودات المبيعات','Sales returns','revenue','debit','company-2:4000','sales_returns',1),
 ('company-2:5000','company-2','5000','تكلفة ومصروفات','Costs and expenses','expense','debit',NULL,'expenses',0),
 ('company-2:5100','company-2','5100','تكلفة البضاعة المباعة','Cost of goods sold','expense','debit','company-2:5000','cogs',1),
 ('company-2:5200','company-2','5200','فروقات وتسويات المخزون','Inventory adjustments','expense','debit','company-2:5000','inventory_adjustments',1);

CREATE TABLE warehouses (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code TEXT NOT NULL,
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  inventory_account_id TEXT NOT NULL,
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  storefront_enabled INTEGER NOT NULL DEFAULT 1 CHECK (storefront_enabled IN (0,1)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  UNIQUE(company_id,id), UNIQUE(company_id,code),
  FOREIGN KEY(company_id,inventory_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT
);
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting) VALUES
 ('company-1:1301','company-1','1301','مخزون مستودع الشركة 1 الرئيسي','Company 1 main warehouse inventory','asset','debit','company-1:1300','warehouse:warehouse-company1-main',1),
 ('company-2:1301','company-2','1301','مخزون مستودع الشركة 2 الرئيسي','Company 2 main warehouse inventory','asset','debit','company-2:1300','warehouse:warehouse-company2-main',1);
INSERT INTO warehouses(id,company_id,code,name_ar,name_en,inventory_account_id,is_default) VALUES
 ('warehouse-company1-main','company-1','MAIN','المستودع الرئيسي','Main warehouse','company-1:1301',1),
 ('warehouse-company2-main','company-2','MAIN','المستودع الرئيسي','Main warehouse','company-2:1301',1);

CREATE TABLE user_company_access (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  granted_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id,company_id)
);
CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  user_id TEXT REFERENCES users(id) ON DELETE RESTRICT,
  customer_type TEXT NOT NULL CHECK (customer_type IN ('guest','cash','credit')),
  display_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  receivable_account_id TEXT NOT NULL,
  credit_status TEXT NOT NULL DEFAULT 'cash' CHECK (credit_status IN ('cash','pending','approved','rejected')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(company_id,id), UNIQUE(company_id,user_id),
  FOREIGN KEY(company_id,receivable_account_id) REFERENCES accounts(company_id,id) ON DELETE RESTRICT,
  CHECK ((customer_type='credit' AND credit_status='approved') OR customer_type<>'credit'),
  CHECK ((customer_type='guest' AND user_id IS NULL) OR (customer_type<>'guest' AND user_id IS NOT NULL))
);
CREATE UNIQUE INDEX idx_customer_one_guest_per_company ON customers(company_id) WHERE customer_type='guest' AND user_id IS NULL;
CREATE TABLE customer_credit_profiles (
  customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
  requested_limit_minor INTEGER NOT NULL CHECK (requested_limit_minor>0),
  approved_limit_minor INTEGER CHECK (approved_limit_minor IS NULL OR approved_limit_minor>=0),
  terms_days INTEGER CHECK (terms_days IS NULL OR terms_days BETWEEN 1 AND 365),
  reviewed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK ((status='approved' AND approved_limit_minor IS NOT NULL AND terms_days IS NOT NULL AND reviewed_by IS NOT NULL) OR status<>'approved')
);
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting) VALUES
 ('company-1:ar-guest','company-1','AR-GUEST','ذمم زوار الشركة 1','Company 1 guest receivable','asset','debit','company-1:1200','customer:guest',1),
 ('company-2:ar-guest','company-2','AR-GUEST','ذمم زوار الشركة 2','Company 2 guest receivable','asset','debit','company-2:1200','customer:guest',1);
INSERT INTO users(id,email,password_hash,display_name,status) VALUES
 ('guest-user-company1','guest-company1@guest.invalid','!disabled!','زائر الشركة 1','closed'),
 ('guest-user-company2','guest-company2@guest.invalid','!disabled!','زائر الشركة 2','closed');
INSERT INTO customers(id,company_id,user_id,customer_type,display_name,email,receivable_account_id) VALUES
 ('customer:company-1:guest','company-1',NULL,'guest','زائر الشركة 1',NULL,'company-1:ar-guest'),
 ('customer:company-2:guest','company-2',NULL,'guest','زائر الشركة 2',NULL,'company-2:ar-guest');

INSERT INTO permissions(id,code,description) VALUES
 ('perm-accounting-read','accounting:read','عرض الحسابات والقيود والتقارير'),
 ('perm-accounting-write','accounting:write','إنشاء وترحيل وعكس القيود'),
 ('perm-inventory-write','inventory:write','إدارة حركات المخزون'),
 ('perm-customers-credit-approve','customers:credit:approve','اعتماد الائتمان وحدوده'),
 ('perm-payments-write','payments:write','تسجيل المقبوضات النقدية'),
 ('perm-companies-manage','companies:manage','إعداد الشركات ومنح نطاق الوصول'),
 ('perm-reports-read','reports:read','عرض التقارير المشتركة'),
 ('perm-customers-credit-apply','customers:credit:apply','طلب حساب ائتماني');
INSERT INTO roles(id,code,name,is_system) VALUES
 ('role-accountant','accountant','محاسب',1),
 ('role-inventory-manager','inventory_manager','مدير المخزون',1),
 ('role-credit-manager','credit_manager','مدير اعتماد العملاء',1);
INSERT INTO role_permissions(role_id,permission_id)
SELECT 'role-admin',id FROM permissions WHERE code IN
 ('accounting:read','accounting:write','inventory:write','customers:credit:approve','payments:write','companies:manage','reports:read');
INSERT INTO role_permissions(role_id,permission_id) VALUES
 ('role-customer','perm-customers-credit-apply'),
 ('role-accountant','perm-accounting-read'),('role-accountant','perm-accounting-write'),('role-accountant','perm-payments-write'),('role-accountant','perm-reports-read'),
 ('role-inventory-manager','perm-inventory-write'),('role-inventory-manager','perm-accounting-read'),('role-inventory-manager','perm-reports-read'),
 ('role-credit-manager','perm-customers-credit-approve'),('role-credit-manager','perm-accounting-read');

INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
SELECT 'account:user:'||u.id||':'||c.id,c.id,'AR-'||substr(replace(u.id,'-',''),1,20),
       'ذمم العميل: '||u.display_name,'Customer receivable: '||u.display_name,
       'asset','debit',c.id||':1200','customer:'||u.id,1
FROM users u CROSS JOIN companies c WHERE u.id NOT LIKE 'guest-user-%';
INSERT INTO customers(id,company_id,user_id,customer_type,display_name,email,phone,receivable_account_id)
SELECT 'customer:user:'||u.id||':'||c.id,c.id,u.id,'cash',u.display_name,u.email,u.phone,
       'account:user:'||u.id||':'||c.id
FROM users u CROSS JOIN companies c WHERE u.id NOT LIKE 'guest-user-%';

CREATE FUNCTION users_create_company_accounts_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id NOT LIKE 'guest-user-%' THEN
    INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
    SELECT 'account:user:'||NEW.id||':'||c.id,c.id,'AR-'||substr(replace(NEW.id,'-',''),1,20),
      'ذمم العميل: '||NEW.display_name,'Customer receivable: '||NEW.display_name,
      'asset','debit',c.id||':1200','customer:'||NEW.id,1 FROM companies c;
    INSERT INTO customers(id,company_id,user_id,customer_type,display_name,email,phone,receivable_account_id)
    SELECT 'customer:user:'||NEW.id||':'||c.id,c.id,NEW.id,'cash',NEW.display_name,NEW.email,NEW.phone,
      'account:user:'||NEW.id||':'||c.id FROM companies c;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER users_create_company_accounts AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION users_create_company_accounts_fn();

CREATE TABLE credit_applications (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  requested_limit_minor INTEGER NOT NULL CHECK (requested_limit_minor>0),
  business_name TEXT NOT NULL,
  registration_ref TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  reviewed_at TIMESTAMPTZ,
  decision_note TEXT,
  UNIQUE(customer_id,id),
  CHECK ((status='pending' AND reviewed_by IS NULL) OR (status<>'pending' AND reviewed_by IS NOT NULL))
);
CREATE UNIQUE INDEX idx_credit_one_pending ON credit_applications(customer_id) WHERE status='pending';
CREATE TABLE fiscal_periods (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  closed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  closed_at TIMESTAMPTZ,
  UNIQUE(company_id,starts_on,ends_on), CHECK (ends_on>starts_on)
);
CREATE UNIQUE INDEX idx_warehouse_default ON warehouses(company_id) WHERE is_default=1;
ALTER TABLE carts ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE RESTRICT;
ALTER TABLE carts ADD COLUMN warehouse_id TEXT REFERENCES warehouses(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE RESTRICT;
ALTER TABLE orders ADD COLUMN warehouse_id TEXT REFERENCES warehouses(id) ON DELETE RESTRICT;
`;
