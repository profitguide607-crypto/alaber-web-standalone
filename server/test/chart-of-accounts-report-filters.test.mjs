import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { CostCenterService } from '../dist/accounting/cost-centers.service.js';
import { CurrencyService } from '../dist/accounting/currency.service.js';
import { FinancialReportingService } from '../dist/accounting/financial-reporting.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const store = new DatabaseService(':memory:');
const db = store.database;
db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
db.prepare("UPDATE companies SET functional_currency='USD' WHERE id='company-2'").run();
db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('coa-admin','coa@example.test','hash','COA Admin','active')").run();
grantCompanyRole(db, 'coa-admin', 'role-admin', 'company-1');
db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('coa-admin','company-1')").run();
const currency = new CurrencyService(store);
const centers = new CostCenterService(store);
const accounting = new AccountingService(store, currency, centers);
const reports = new FinancialReportingService(store, accounting, currency, centers);
const account = (company, key) => db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=?').get(company, key).id;

after(() => store.onModuleDestroy());

test('chart is company-scoped and generates a safe child code from the selected parent', () => {
  const parent = db.prepare("SELECT id FROM accounts WHERE company_id='company-1' AND code='1000'").get().id;
  const preview = accounting.nextAccountCode('coa-admin', 'company-1', parent);
  assert.equal(preview.parentAccountId, parent);
  assert.match(preview.code, /^\d+$/);
  const created = accounting.createAccount('coa-admin', 'company-1', {
    nameAr: 'حساب نقدي فرعي', nameEn: 'Cash sub-account', accountType: 'asset', normalBalance: 'debit',
    parentAccountId: parent, isPosting: true,
  });
  assert.equal(created.code, preview.code);
  assert.equal(accounting.chart('coa-admin', 'company-1').some((row) => row.id === created.id), true);
  assert.throws(() => accounting.chart('coa-admin', 'company-2'), { status: 403 });
  assert.throws(() => accounting.createAccount('coa-admin', 'company-1', {
    nameAr: 'نوع خاطئ', nameEn: 'Wrong type', accountType: 'revenue', normalBalance: 'credit', parentAccountId: parent, isPosting: true,
  }), { status: 409 });
});

test('customer filter is single-company and validates customer ownership before querying reports', () => {
  const otherCustomer = db.prepare("SELECT id FROM customers WHERE company_id='company-2' LIMIT 1").get();
  assert.ok(otherCustomer);
  assert.throws(() => reports.profitAndLoss('coa-admin', ['company-1'], '2026-10-01', '2026-10-31', 'JOD', undefined, otherCustomer.id), { status: 400 });
  assert.throws(() => reports.profitAndLoss('coa-admin', ['company-1', 'company-2'], '2026-10-01', '2026-10-31', 'JOD', undefined, otherCustomer.id), { status: 400 });
});
