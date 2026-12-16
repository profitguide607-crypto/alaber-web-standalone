import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { MarketplaceService } from '../dist/marketplace/marketplace.service.js';

const stores = [];
function fixture() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  const db = store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('market-admin','market@example.test','hash','Market admin','active')").run();
  grantCompanyRole(db,'market-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('market-admin','company-1')").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('market-cat','market','السوق');
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('market-product','market-cat','M-1','market-product','منتج سوقي','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('market-variant','market-product','M-1-A','النسخة الأساسية');`);
  return { store, marketplace: new MarketplaceService(store, new AccountingService(store)) };
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

test('creates scoped source, partner and listing with real MOQ filters', () => {
  const { marketplace } = fixture();
  const source = marketplace.createSource('market-admin', 'company-1', { code: 'faire-like', name: 'Wholesale source', sourceType: 'b2b_wholesale', countryCode: 'US' });
  const partner = marketplace.createPartner('market-admin', 'company-1', { sourceId: source.id, displayName: 'North brand', partnerType: 'brand' });
  marketplace.createListing('market-admin', 'company-1', {
    sourceId: source.id, partnerId: partner.id, variantId: 'market-variant', listingMode: 'wholesale', fulfillmentMode: 'supplier',
    currency: 'USD', minUnits: 12, expiryCapability: 'optional_lot_level',
  });
  assert.equal(marketplace.sources('market-admin', 'company-1')[0].listing_count, 1);
  assert.equal(marketplace.listings('market-admin', 'company-1', { minUnits: 10 }).items.length, 1);
  assert.equal(marketplace.listings('market-admin', 'company-1', { minUnits: 20 }).items.length, 0);
  assert.throws(() => marketplace.createListing('market-admin', 'company-1', {
    partnerId: partner.id, listingMode: 'wholesale', fulfillmentMode: 'supplier',
  }), { status: 400 });
});

test('approval queue is isolated by company and prevents duplicate open cases', () => {
  const { marketplace } = fixture();
  const source = marketplace.createSource('market-admin', 'company-1', { code: 'direct-x', name: 'Direct', sourceType: 'direct_supplier' });
  const partner = marketplace.createPartner('market-admin', 'company-1', { sourceId: source.id, displayName: 'Direct supplier', partnerType: 'supplier' });
  const approval = marketplace.submitApproval('market-admin', 'company-1', 'partner', partner.id, 'seller_onboarding', { document: 'kyb-1' });
  assert.equal(approval.status, 'submitted');
  assert.equal(marketplace.approvals('market-admin', 'company-1').length, 1);
  assert.throws(() => marketplace.submitApproval('market-admin', 'company-1', 'partner', partner.id, 'seller_onboarding'), { status: 409 });
  assert.throws(() => marketplace.sources('market-admin', 'company-2'), { status: 403 });
});

test('approval submission rejects missing entities and entities owned by another company', () => {
  const { store, marketplace } = fixture();
  const db = store.database;
  db.prepare("INSERT INTO companies(id,code,name_ar,name_en) VALUES('company-other','OTHER','شركة أخرى','Other company')").run();
  db.prepare("INSERT INTO marketplace_partners(id,company_id,display_name,partner_type) VALUES('foreign-partner','company-other','Foreign partner','supplier')").run();
  assert.throws(() => marketplace.submitApproval('market-admin', 'company-1', 'partner', 'not-there', 'seller_onboarding'), { status: 404 });
  assert.throws(() => marketplace.submitApproval('market-admin', 'company-1', 'partner', 'foreign-partner', 'seller_onboarding'), { status: 404 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM marketplace_approval_cases').get().n, 0);
});
