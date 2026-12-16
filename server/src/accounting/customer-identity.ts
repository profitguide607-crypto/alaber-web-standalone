import { ConflictException, NotFoundException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

export function ensureCompanyCustomer(
  db: DatabaseSync,
  userId: string,
  companyId: string,
) {
  const existing = db
    .prepare(
      'SELECT id,receivable_account_id FROM customers WHERE company_id=? AND user_id=? AND is_active=1',
    )
    .get(companyId, userId) as
    | { id: string; receivable_account_id: string }
    | undefined;
  if (existing) return existing;

  const user = db
    .prepare(
      "SELECT u.id,COALESCE(c.email,u.email) AS email,COALESCE(c.phone,u.phone) AS phone,u.display_name FROM users u LEFT JOIN account_contacts c ON c.user_id=u.id WHERE u.id=? AND u.status='active'",
    )
    .get(userId) as
    | { id: string; email: string; phone: string | null; display_name: string }
    | undefined;
  if (!user) throw new NotFoundException('Active customer user not found');
  const company = db
    .prepare('SELECT id FROM companies WHERE id=? AND is_active=1')
    .get(companyId) as { id: string } | undefined;
  if (!company) throw new NotFoundException('Active company not found');
  const parent = db
    .prepare(
      "SELECT id FROM accounts WHERE company_id=? AND system_key='receivables' AND is_active=1 AND is_posting=0",
    )
    .get(companyId) as { id: string } | undefined;
  if (!parent) {
    throw new ConflictException(
      'Company receivable control account is not configured',
    );
  }

  const accountId = `account:user:${userId}:${companyId}`;
  const customerId = `customer:user:${userId}:${companyId}`;
  const accountCode = `AR-${Buffer.from(userId, 'utf8').toString('hex')}`;
  db.prepare(`
    INSERT OR IGNORE INTO accounts(
      id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting
    ) VALUES(?,?,?,?,?,'asset','debit',?,?,1)
  `).run(
    accountId,
    companyId,
    accountCode,
    `ذمم العميل: ${user.display_name}`,
    `Customer receivable: ${user.display_name}`,
    parent.id,
    `customer:${userId}`,
  );
  const account = db
    .prepare(
      'SELECT id FROM accounts WHERE company_id=? AND system_key=? AND is_active=1',
    )
    .get(companyId, `customer:${userId}`) as { id: string } | undefined;
  if (!account) {
    throw new ConflictException('Customer receivable account could not be created');
  }

  db.prepare(`
    INSERT OR IGNORE INTO customers(
      id,company_id,user_id,customer_type,display_name,email,phone,receivable_account_id
    ) VALUES(?,?,?,'cash',?,?,?,?)
  `).run(
    customerId,
    companyId,
    userId,
    user.display_name,
    user.email,
    user.phone,
    account.id,
  );
  const customer = db
    .prepare(
      'SELECT id,receivable_account_id FROM customers WHERE company_id=? AND user_id=? AND is_active=1',
    )
    .get(companyId, userId) as
    | { id: string; receivable_account_id: string }
    | undefined;
  if (!customer) {
    throw new ConflictException('Company-scoped customer record could not be created');
  }
  return customer;
}
