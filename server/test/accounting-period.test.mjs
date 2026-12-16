import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const stores = [];
const COMPANY_A = 'company-1';
const COMPANY_B = 'company-2';
const START = '2026-01-01';
const END = '2026-12-31';

beforeEach(() => mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-15T12:00:00Z') }));

function fixture() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  const db = store.database;
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status)
    VALUES('period-admin','period@example.test','hash','Period Admin','active')`).run();
  grantCompanyRole(db, 'period-admin', 'role-admin', COMPANY_A);
  db.prepare("UPDATE companies SET functional_currency='JOD'").run();
  return { db, accounting: new AccountingService(store) };
}

afterEach(() => {
  mock.timers.reset();
  while (stores.length) stores.pop().onModuleDestroy();
});

function expectStatus(operation, status) {
  assert.throws(operation, (error) => error?.getStatus?.() === status);
}

function addBalancedDraft(db, id, companyId, occurredAt) {
  db.prepare(`INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description)
    VALUES(?,?,?,?,?,'period isolation test')`).run(id, companyId, `J-${id}`, 'JOD', occurredAt);
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,debit_minor)
    VALUES(?,?,?, ?,100)`).run(`${id}-debit`, id, companyId, `${companyId}:1100`);
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,credit_minor)
    VALUES(?,?,?, ?,100)`).run(`${id}-credit`, id, companyId, `${companyId}:4100`);
}

test('period closure refuses drafts, audits the close, and makes the closed period immutable', () => {
  const { db, accounting } = fixture();
  db.prepare(`INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description)
    VALUES('draft-in-period',?,'D-PERIOD-1','JOD','2026-04-15T00:00:00.000Z','draft')`).run(COMPANY_A);
  expectStatus(() => accounting.closePeriod('period-admin', COMPANY_A, START, END), 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM fiscal_periods WHERE company_id=?').get(COMPANY_A).n, 0);

  db.prepare("DELETE FROM journal_entries WHERE id='draft-in-period'").run();
  const closed = accounting.closePeriod('period-admin', COMPANY_A, START, END);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.companyId, COMPANY_A);
  const row = db.prepare('SELECT status,closed_by,starts_on,ends_on FROM fiscal_periods WHERE id=?').get(closed.id);
  assert.deepEqual({ ...row }, { status: 'closed', closed_by: 'period-admin', starts_on: START, ends_on: END });
  const audit = db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='accounting.period_closed' AND entity_id=?").get(closed.id);
  assert.equal(audit.actor_user_id, 'period-admin');
  assert.deepEqual(JSON.parse(audit.metadata_json), { startsOn: START, endsOn: END });

  expectStatus(() => accounting.closePeriod('period-admin', COMPANY_A, START, END), 409);
  expectStatus(() => accounting.closePeriod('period-admin', COMPANY_A, '2026-06-01', '2026-09-30'), 409);
  expectStatus(() => accounting.closePeriod('period-admin', COMPANY_B, START, END), 403);
  assert.throws(() => db.prepare("UPDATE fiscal_periods SET status='open' WHERE id=?").run(closed.id));
  assert.throws(() => db.prepare("UPDATE fiscal_periods SET ends_on='2027-01-31' WHERE id=?").run(closed.id));
  assert.throws(() => db.prepare('DELETE FROM fiscal_periods WHERE id=?').run(closed.id));
});

test('a closed period blocks posting only for its company', () => {
  const { db, accounting } = fixture();
  accounting.closePeriod('period-admin', COMPANY_A, START, END);
  addBalancedDraft(db, 'entry-a', COMPANY_A, '2026-04-15T00:00:00.000Z');
  assert.throws(() => db.prepare("UPDATE journal_entries SET status='posted',posted_at=datetime('now') WHERE id='entry-a'").run(),
    /accounting period is closed/);
  assert.equal(db.prepare("SELECT status FROM journal_entries WHERE id='entry-a'").get().status, 'draft');

  addBalancedDraft(db, 'entry-b', COMPANY_B, '2026-04-15T00:00:00.000Z');
  db.prepare("UPDATE journal_entries SET status='posted',posted_at=datetime('now') WHERE id='entry-b'").run();
  assert.equal(db.prepare("SELECT status FROM journal_entries WHERE id='entry-b'").get().status, 'posted');
});

test('balance sheet rejects impossible Gregorian asOf dates and accepts leap days', () => {
  const { accounting } = fixture();
  expectStatus(() => accounting.balanceSheet('period-admin', COMPANY_A, '2026-02-30'), 400);
  expectStatus(() => accounting.balanceSheet('period-admin', COMPANY_A, '2023-02-29'), 400);
  assert.equal(accounting.balanceSheet('period-admin', COMPANY_A, '2024-02-29').asOf, '2024-02-29');
});
