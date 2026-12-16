import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { WalletAccountsService } from '../dist/accounting/wallet-accounts.service.js';
import { AccountCurrenciesService } from '../dist/accounting/account-currencies.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const store = new DatabaseService(':memory:');
const db = store.database;
db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('wallet-admin','wallet-admin@example.test','hash','Wallet Admin','active')").run();
grantCompanyRole(db, 'wallet-admin', 'role-admin');
db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('wallet-admin','company-1')").run();
const accounting = new AccountingService(store);
const wallets = new WalletAccountsService(store, accounting);
after(() => store.onModuleDestroy());

test('wallet accounts create scoped posting assets without retaining a full identifier', () => {
  const wallet = wallets.create('wallet-admin', 'company-1', {
    code: '1120', nameAr: 'محفظة تجريبية', nameEn: 'Test Wallet', providerName: 'Example Wallet', accountLast4: 'A821', currency: 'YER',
  });
  assert.equal(wallet.provider_name, 'Example Wallet');
  assert.equal(wallet.account_last4, 'A821');
  assert.equal(wallet.currency, 'YER');
  assert.equal('account_number' in wallet, false);
  const ledger = db.prepare('SELECT company_id,account_type,normal_balance,parent_account_id,system_key,is_posting,currency_mode FROM accounts WHERE id=?').get(wallet.ledger_account_id);
  assert.equal(ledger.company_id, 'company-1');
  assert.equal(ledger.account_type, 'asset');
  assert.equal(ledger.normal_balance, 'debit');
  assert.equal(ledger.parent_account_id, 'company-1:1000');
  assert.equal(ledger.system_key, `wallet:${wallet.id}`);
  assert.equal(ledger.is_posting, 1);
  assert.equal(ledger.currency_mode, 'multi');
  const currencies = new AccountCurrenciesService(store, accounting);
  assert.deepEqual(currencies.list('wallet-admin', 'company-1', 'wallet', wallet.id).map((row) => row.currency), ['YER']);
  currencies.add('wallet-admin', 'company-1', 'wallet', wallet.id, 'USD');
  assert.deepEqual(currencies.list('wallet-admin', 'company-1', 'wallet', wallet.id).map((row) => row.currency), ['USD', 'YER']);
  assert.throws(() => currencies.add('wallet-admin', 'company-1', 'wallet', wallet.id, 'USD'), { status: 409 });
  assert.deepEqual(currencies.list('wallet-admin', 'company-1', 'wallet', wallet.id).map((row) => row.currency), ['USD', 'YER']);
  assert.throws(() => wallets.create('wallet-admin', 'company-1', {
    code: '1120', nameAr: 'مكرر', nameEn: 'Duplicate', providerName: 'Example Wallet', accountLast4: 'A822', currency: 'YER',
  }), { status: 409 });
  assert.deepEqual(wallets.setActive('wallet-admin', 'company-1', wallet.id, false), { id: wallet.id, isActive: false });
  assert.equal(db.prepare('SELECT is_active FROM accounts WHERE id=?').get(wallet.ledger_account_id).is_active, 0);
});
