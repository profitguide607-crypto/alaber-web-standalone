import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { after, test } from 'node:test';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { CustomerDirectoryService } from '../dist/accounting/customer-directory.service.js';

const store = new DatabaseService(':memory:');
const accounting = new AccountingService(store);
const directory = new CustomerDirectoryService(store, accounting);
const db = store.database;
const userId = 'statement-accountant';
db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status)
  VALUES(?,'statement@example.test','not-used','Customer Ledger','active')`).run(userId);
grantCompanyRole(db,userId,'role-admin');
db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
const customerId = `customer:user:${userId}:company-1`;
const receivableId = `account:user:${userId}:company-1`;
function journal(date, debitMinor, creditMinor, description) {
  const lines = debitMinor > 0
    ? [
        { accountId: receivableId, debitMinor },
        { accountId: 'company-1:1100', creditMinor: debitMinor },
      ]
    : [
        { accountId: 'company-1:1100', debitMinor: creditMinor },
        { accountId: receivableId, creditMinor },
      ];
  return accounting.createJournal(userId, 'company-1', {
    currency: 'JOD', occurredAt: `${date}T12:00:00.000Z`, description,
    lines,
  });
}

// Separate balanced entries keep the ledger source of truth in the production posting service.
journal('2025-12-31', 500, 0, 'Opening receivable');
journal('2026-01-10', 300, 0, 'Invoice movement');
journal('2026-01-20', 0, 100, 'Receipt movement');
after(() => store.onModuleDestroy());

test('customer directory is company-scoped, bounded, and excludes ledger account internals', () => {
  const items = directory.list(userId, 'company-1', 'Customer Ledger');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, customerId);
  assert.equal('receivable_account_id' in items[0], false);
  assert.deepEqual(directory.list(userId, 'company-1', '%'), []);
  assert.throws(() => directory.list(userId, 'company-2', 'Customer Ledger'), ForbiddenException);
  assert.throws(() => directory.list(userId, 'company-1', '', '101'), BadRequestException);
  assert.throws(() => directory.list(userId, 'company-1', 'x'.repeat(101)), BadRequestException);
  assert.throws(() => directory.list('unprivileged', 'company-1'), ForbiddenException);
});

test('customer statement returns opening balance and posted-period movement totals', () => {
  const statement = directory.statement(userId, 'company-1', customerId, '2026-01-01', '2026-01-31');
  assert.equal(statement.openingBalanceMinor, 500);
  assert.equal(statement.totalDebitMinor, 300);
  assert.equal(statement.totalCreditMinor, 100);
  assert.equal(statement.closingBalanceMinor, 700);
  assert.equal(statement.rows.length, 2);
  assert.throws(() => directory.statement(userId, 'company-1', customerId, '2026-02-31', '2026-03-01'), BadRequestException);
  assert.throws(() => directory.statement(userId, 'company-1', customerId, '2026-02-01', '2026-01-01'), BadRequestException);
});
