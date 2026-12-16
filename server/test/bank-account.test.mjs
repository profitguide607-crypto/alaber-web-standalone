import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { BankAccountsService } from '../dist/accounting/bank-accounts.service.js';

const store = new DatabaseService(':memory:');
const db = store.database;
db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('bank-admin','bank-admin@example.test','hash','Bank Admin','active')").run();
grantCompanyRole(db,'bank-admin','role-admin');
db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('bank-admin','company-1')").run();
const accounting = new AccountingService(store);
const banks = new BankAccountsService(store, accounting);
after(() => store.onModuleDestroy());

test('bank accounts create scoped ledger assets and never retain a full account number', () => {
  const bank = banks.create('bank-admin', 'company-1', {
    code: '1110', nameAr: 'البنك التجريبي', nameEn: 'Test Bank', bankName: 'Example Bank', accountLast4: '4821',
  });
  assert.equal(bank.bank_name, 'Example Bank');
  assert.equal(bank.account_last4, '4821');
  assert.equal('account_number' in bank, false);
  const ledger = db.prepare('SELECT company_id,account_type,normal_balance,parent_account_id,system_key,is_posting FROM accounts WHERE id=?')
    .get(bank.ledger_account_id);
  assert.equal(ledger.company_id, 'company-1');
  assert.equal(ledger.account_type, 'asset');
  assert.equal(ledger.normal_balance, 'debit');
  assert.equal(ledger.parent_account_id, 'company-1:1000');
  assert.equal(ledger.system_key, `bank:${bank.id}`);
  assert.equal(ledger.is_posting, 1);
  assert.throws(() => banks.create('bank-admin', 'company-1', {
    code: '1110', nameAr: 'مكرر', nameEn: 'Duplicate', bankName: 'Example Bank', accountLast4: '9999',
  }), { status: 409 });
  assert.throws(() => banks.create('unprivileged', 'company-1', {
    code: '1111', nameAr: 'غير مخول', nameEn: 'Unauthorized', bankName: 'Example Bank', accountLast4: '4822',
  }), { status: 403 });
  assert.equal(banks.list('bank-admin', 'company-1').length, 1);
  assert.deepEqual(banks.setActive('bank-admin', 'company-1', bank.id, false), { id: bank.id, isActive: false });
  assert.equal(db.prepare('SELECT is_active FROM accounts WHERE id=?').get(bank.ledger_account_id).is_active, 0);
  assert.equal(banks.list('bank-admin', 'company-1')[0].is_active, 0);
});
