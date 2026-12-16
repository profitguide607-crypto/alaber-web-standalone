import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';

const stores = [];
function fixture() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  const db = store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('offer-admin','offer@example.test','hash','Offer admin','active')").run();
  grantCompanyRole(db,'offer-admin','role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('offer-admin','company-1')").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('offer-cat','offer','عروض');
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('offer-product','offer-cat','O-1','offer-product','منتج العروض','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('offer-variant','offer-product','O-1-A','النسخة الأساسية');`);
  const accounting = new AccountingService(store);
  return { store, db, offers: new MarketplaceOfferService(store, accounting) };
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

function activate(db, offerId) {
  db.prepare("UPDATE marketplace_offers SET status='active' WHERE id=?").run(offerId);
}

test('evaluates scoped percentage, fixed, coupon and quantity-tier offers deterministically', () => {
  const { db, offers } = fixture();
  const percent = offers.create('offer-admin', 'company-1', {
    offerType: 'percent', valueBps: 1000, fundingParty: 'retailer', stackable: false,
    scope: { variantIds: ['offer-variant'] },
  });
  const fixed = offers.create('offer-admin', 'company-1', {
    offerType: 'fixed', valueMinor: 100, fundingParty: 'supplier', stackable: false,
    eligibility: { minQuantity: 2 },
  });
  const coupon = offers.create('offer-admin', 'company-1', {
    offerType: 'coupon', valueBps: 500, fundingParty: 'shared', stackable: true,
    eligibility: { couponCode: 'WELCOME' },
  });
  const tier = offers.create('offer-admin', 'company-1', {
    offerType: 'quantity_tier', fundingParty: 'retailer', stackable: true,
    scope: { tiers: [{ minUnits: 2, valueBps: 1500 }] },
  });
  [percent, fixed, coupon, tier].forEach((offer) => activate(db, offer.id));
  const result = offers.evaluate('offer-admin', 'company-1', {
    currency: 'JOD', subtotalMinor: 2000, couponCode: 'WELCOME',
    lines: [{ variantId: 'offer-variant', quantity: 2, unitPriceMinor: 1000 }],
  });
  assert.equal(result.discountMinor, 400);
  assert.equal(result.totalMinor, 1600);
  assert.equal(result.selected[0].offerType, 'quantity_tier');
  assert.ok(result.rejected.some((item) => item.reason === 'minimum_quantity_not_met') === false);
});

test('prevents unsafe stacking, unknown funding and redemptions beyond the cap', () => {
  const { db, offers } = fixture();
  const best = offers.create('offer-admin', 'company-1', {
    offerType: 'percent', valueBps: 2000, fundingParty: 'retailer', stackable: false, maxRedemptions: 1,
  });
  const second = offers.create('offer-admin', 'company-1', {
    offerType: 'percent', valueBps: 500, fundingParty: 'retailer', stackable: true,
  });
  const unknown = offers.create('offer-admin', 'company-1', {
    offerType: 'fixed', valueMinor: 900, fundingParty: 'unknown', stackable: true,
  });
  [best, second, unknown].forEach((offer) => activate(db, offer.id));
  const first = offers.evaluate('offer-admin', 'company-1', {
    currency: 'JOD', subtotalMinor: 1000,
    lines: [{ variantId: 'offer-variant', quantity: 1, unitPriceMinor: 1000 }],
  });
  assert.equal(first.discountMinor, 200);
  assert.equal(first.selected.length, 1);
  assert.ok(first.rejected.some((item) => item.reason === 'funding_party_unknown'));
  db.prepare(`INSERT INTO marketplace_offer_redemptions(id,company_id,offer_id,idempotency_key,discount_minor,currency,status)
    VALUES('redemption-1','company-1',?,'key-1',200,'JOD','committed')`).run(best.id);
  const secondRun = offers.evaluate('offer-admin', 'company-1', {
    currency: 'JOD', subtotalMinor: 1000,
    lines: [{ variantId: 'offer-variant', quantity: 1, unitPriceMinor: 1000 }],
  });
  assert.equal(secondRun.selected[0].offerId, second.id);
});

test('percentage offer discounts only matching product lines, not the whole cart', () => {
  const { db, offers } = fixture();
  db.exec(`INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('offer-product-other','offer-cat','O-2','offer-product-other','منتج آخر','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('offer-variant-other','offer-product-other','O-2-A','نسخة أخرى');`);
  const offer = offers.create('offer-admin', 'company-1', {
    offerType: 'percent', valueBps: 1000, fundingParty: 'retailer', scope: { variantIds: ['offer-variant'] },
  });
  activate(db, offer.id);
  const result = offers.evaluate('offer-admin', 'company-1', {
    currency: 'JOD', subtotalMinor: 3000,
    lines: [
      { variantId: 'offer-variant', quantity: 1, unitPriceMinor: 1000 },
      { variantId: 'offer-variant-other', quantity: 2, unitPriceMinor: 1000 },
    ],
  });
  assert.equal(result.discountMinor, 100);
  assert.equal(result.totalMinor, 2900);
});

test('evaluates BOGO, bundle, price-match and make-an-offer policies', () => {
  const { db, offers } = fixture();
  db.exec(`INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('offer-product-2','offer-cat','O-2','offer-product-2','منتج ثان','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('offer-variant-2','offer-product-2','O-2-A','النسخة الثانية');`);
  const bogo = offers.create('offer-admin', 'company-1', { offerType: 'bogo', fundingParty: 'retailer', scope: { buyVariantId: 'offer-variant', getVariantId: 'offer-variant-2' } });
  const bundle = offers.create('offer-admin', 'company-1', { offerType: 'bundle', fundingParty: 'supplier', scope: { components: [{ variantId: 'offer-variant', quantity: 1 }, { variantId: 'offer-variant-2', quantity: 1 }], bundlePriceMinor: 1500 } });
  const match = offers.create('offer-admin', 'company-1', { offerType: 'price_match', fundingParty: 'platform', scope: { competitorPriceMinor: 700 } });
  const makeOffer = offers.create('offer-admin', 'company-1', { offerType: 'make_an_offer', fundingParty: 'retailer', scope: { minAcceptableMinor: 1500 } });
  [bogo, bundle, match, makeOffer].forEach((offer) => activate(db, offer.id));
  const input = { currency: 'JOD', subtotalMinor: 2000, proposedTotalMinor: 1600,
    lines: [{ variantId: 'offer-variant', quantity: 1, unitPriceMinor: 1000 }, { variantId: 'offer-variant-2', quantity: 1, unitPriceMinor: 1000 }] };
  db.prepare("UPDATE marketplace_offers SET status='paused' WHERE id<>?").run(bogo.id);
  let result = offers.evaluate('offer-admin', 'company-1', input);
  assert.equal(result.selected[0].offerType, 'bogo'); assert.equal(result.discountMinor, 1000);
  for (const offer of [bundle, match, makeOffer]) {
    db.prepare("UPDATE marketplace_offers SET status='paused'").run(); db.prepare("UPDATE marketplace_offers SET status='active' WHERE id=?").run(offer.id);
    result = offers.evaluate('offer-admin', 'company-1', input);
    assert.equal(result.selected[0].offerType, offer.offer_type); assert.ok(result.discountMinor >= 0);
  }
});

test('requires approved case before activating a draft offer', () => {
  const { db, offers } = fixture();
  const offer = offers.create('offer-admin', 'company-1', {
    offerType: 'free_shipping', fundingParty: 'retailer', stackable: true,
  });
  assert.throws(() => offers.activate('offer-admin', 'company-1', offer.id), { status: 409 });
  db.prepare(`INSERT INTO marketplace_approval_cases(id,company_id,entity_type,entity_id,approval_type,status)
    VALUES('offer-approval','company-1','offer',?,'promotion','approved')`).run(offer.id);
  const activated = offers.activate('offer-admin', 'company-1', offer.id);
  assert.equal(activated.status, 'active');
});
