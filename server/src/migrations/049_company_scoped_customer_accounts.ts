export const companyScopedCustomerAccountsMigration = `
DROP TRIGGER IF EXISTS users_create_company_accounts;

CREATE TRIGGER user_company_access_creates_customer_account
AFTER INSERT ON user_company_access
WHEN EXISTS (
  SELECT 1 FROM users u
  WHERE u.id=NEW.user_id AND u.status='active' AND u.id NOT LIKE 'guest-user-%'
)
BEGIN
  INSERT OR IGNORE INTO accounts(
    id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting
  )
  SELECT
    'account:user:'||u.id||':'||c.id,
    c.id,
    'AR-'||hex(CAST(u.id AS BLOB)),
    'ذمم العميل: '||u.display_name,
    'Customer receivable: '||u.display_name,
    'asset','debit',
    (SELECT a.id FROM accounts a WHERE a.company_id=c.id AND a.system_key='receivables' AND a.is_active=1),
    'customer:'||u.id,
    1
  FROM users u JOIN companies c ON c.id=NEW.company_id
  WHERE u.id=NEW.user_id AND c.is_active=1;

  INSERT OR IGNORE INTO customers(
    id,company_id,user_id,customer_type,display_name,email,phone,receivable_account_id
  )
  SELECT
    'customer:user:'||u.id||':'||c.id,
    c.id,
    u.id,
    'cash',
    u.display_name,
    u.email,
    u.phone,
    (SELECT a.id FROM accounts a WHERE a.company_id=c.id AND a.system_key='customer:'||u.id AND a.is_active=1)
  FROM users u JOIN companies c ON c.id=NEW.company_id
  WHERE u.id=NEW.user_id AND c.is_active=1;
END;
`;
