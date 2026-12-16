import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';

const stores = [];
function fixture() {
  const store = new DatabaseService(':memory:'); stores.push(store);
  const db = store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('commission-admin','commission@example.test','hash','Commission Admin','active')").run();
  grantCompanyRole(db,'commission-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('commission-admin','company-1')").run();
  return { store, db, service: new MarketplaceCommissionService(store, new AccountingService(store)) };
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

test('creates and activates a commission rule only after approved review', () => {
  const { db, service } = fixture();
  const rule = service.create('commission-admin', 'company-1', {
    commissionType: 'referral', basis: 'net_order', rateBps: 750, currency: 'JOD', validFrom: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(rule.status, 'draft');
  assert.throws(() => service.activate('commission-admin', 'company-1', rule.id), { status: 409 });
  db.prepare(`INSERT INTO marketplace_approval_cases(id,company_id,entity_type,entity_id,approval_type,status)
    VALUES('commission-approval','company-1','commission_rule',?,'commission','approved')`).run(rule.id);
  const activated = service.activate('commission-admin', 'company-1', rule.id);
  assert.equal(activated.status, 'active');
});
