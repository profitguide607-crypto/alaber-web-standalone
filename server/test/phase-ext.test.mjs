import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { catalogAlbumAndTypesMigration } from '../dist/migrations/059_catalog_album_and_types.js';
import { customerWhatsappRegistrationMigration } from '../dist/migrations/060_customer_whatsapp_registration.js';
import { deliveryAndShipmentsMigration } from '../dist/migrations/061_delivery_and_shipments.js';
import {
  AlbumError,
  MAX_IMAGES_PER_PRODUCT,
  addImage,
  coverImage,
  listImages,
  removeImage,
  reorder,
  setPrimary,
} from '../dist/catalog/product-album.js';
import {
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  RegistrationError,
  assertCanAttempt,
  assertCanSend,
  assertCreditDocuments,
  generateOtp,
  hashOtp,
  nextStatus,
  pointsForOrder,
  tierForSpend,
  toE164,
  verifyOtp,
} from '../dist/customers/whatsapp-registration.js';
import {
  assertTransition,
  bestQuote,
  canTransition,
  orderStatusForShipment,
  quoteDelivery,
  shipmentLabel,
} from '../dist/shipping/shipping.js';

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(catalogAlbumAndTypesMigration);
  db.exec(customerWhatsappRegistrationMigration);
  db.exec(deliveryAndShipmentsMigration);
  return db;
}

test('059 creates the album, type and offer tables', () => {
  const db = freshDb();
  const names = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const table of [
    'x7_product_types',
    'x7_type_attributes',
    'x7_album_images',
    'x7_attr_values',
    'x7_offers',
  ]) {
    assert.ok(names.includes(table), `missing ${table}`);
  }
});

test('the first image becomes the cover automatically', () => {
  const db = freshDb();
  const first = addImage(db, { productId: 'p1', storageKey: 'products/p1/a.jpg' });
  assert.equal(first.isPrimary, true);
  assert.equal(first.position, 0);
  assert.equal(coverImage(db, 'p1')?.id, first.id);
});

test('a second image does not steal the cover', () => {
  const db = freshDb();
  addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  const second = addImage(db, { productId: 'p1', storageKey: 'b.jpg' });
  assert.equal(second.isPrimary, false);
  assert.equal(second.position, 1);
});

test('exactly one cover survives repeated promotion', () => {
  const db = freshDb();
  const a = addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  const b = addImage(db, { productId: 'p1', storageKey: 'b.jpg' });
  const c = addImage(db, { productId: 'p1', storageKey: 'c.jpg' });
  setPrimary(db, 'p1', b.id);
  setPrimary(db, 'p1', c.id);
  const primaries = listImages(db, 'p1').filter((i) => i.isPrimary);
  assert.equal(primaries.length, 1);
  assert.equal(primaries[0].id, c.id);
  assert.notEqual(primaries[0].id, a.id);
});

test('the storage engine refuses a second cover even on raw insert', () => {
  const db = freshDb();
  addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO x7_album_images(id,product_id,storage_key,position,is_primary,created_at_ms)
         VALUES('x','p1','b.jpg',9,1,0)`,
      )
      .run(),
  );
});

test('the album is capped at ten images', () => {
  const db = freshDb();
  for (let i = 0; i < MAX_IMAGES_PER_PRODUCT; i++) {
    addImage(db, { productId: 'p1', storageKey: `i${i}.jpg` });
  }
  assert.throws(
    () => addImage(db, { productId: 'p1', storageKey: 'overflow.jpg' }),
    (error) => error instanceof AlbumError && error.code === 'too_many',
  );
});

test('reordering survives the unique position constraint', () => {
  const db = freshDb();
  const a = addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  const b = addImage(db, { productId: 'p1', storageKey: 'b.jpg' });
  const c = addImage(db, { productId: 'p1', storageKey: 'c.jpg' });
  reorder(db, 'p1', [c.id, a.id, b.id]);
  assert.deepEqual(
    listImages(db, 'p1').map((i) => i.id),
    [c.id, a.id, b.id],
  );
  assert.deepEqual(
    listImages(db, 'p1').map((i) => i.position),
    [0, 1, 2],
  );
});

test('a partial or duplicated order is rejected', () => {
  const db = freshDb();
  const a = addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  const b = addImage(db, { productId: 'p1', storageKey: 'b.jpg' });
  assert.throws(() => reorder(db, 'p1', [a.id]), AlbumError);
  assert.throws(() => reorder(db, 'p1', [a.id, a.id]), AlbumError);
  assert.throws(() => reorder(db, 'p1', [a.id, b.id, 'ghost']), AlbumError);
});

test('deleting the cover promotes the next image and closes the gap', () => {
  const db = freshDb();
  const a = addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  const b = addImage(db, { productId: 'p1', storageKey: 'b.jpg' });
  const c = addImage(db, { productId: 'p1', storageKey: 'c.jpg' });
  assert.equal(removeImage(db, 'p1', a.id), true);
  const left = listImages(db, 'p1');
  assert.equal(left.length, 2);
  assert.equal(left[0].id, b.id);
  assert.equal(left[0].isPrimary, true);
  assert.deepEqual(left.map((i) => i.position), [0, 1]);
  assert.equal(left.some((i) => i.id === c.id), true);
});

test('unsupported mime types and hostile keys are refused', () => {
  const db = freshDb();
  assert.throws(
    () => addImage(db, { productId: 'p1', storageKey: 'a.gif', contentType: 'image/gif' }),
    (e) => e instanceof AlbumError && e.code === 'unsupported_mime',
  );
  assert.throws(
    () => addImage(db, { productId: 'p1', storageKey: '..\u0000/etc/passwd' }),
    (e) => e instanceof AlbumError && e.code === 'invalid_key',
  );
  assert.throws(
    () => addImage(db, { productId: '   ', storageKey: 'a.jpg' }),
    (e) => e instanceof AlbumError && e.code === 'invalid_key',
  );
});

test('promoting another product image is refused', () => {
  const db = freshDb();
  const other = addImage(db, { productId: 'p2', storageKey: 'z.jpg' });
  addImage(db, { productId: 'p1', storageKey: 'a.jpg' });
  assert.throws(
    () => setPrimary(db, 'p1', other.id),
    (e) => e instanceof AlbumError && e.code === 'not_owner',
  );
});

test('a product type rejects a duplicated attribute code', () => {
  const db = freshDb();
  db.prepare(
    'INSERT INTO x7_product_types(id,name,slug,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?)',
  ).run('t1', 'ملابس', 'clothing', 0, 0);
  const insert = db.prepare(
    `INSERT INTO x7_type_attributes(id,product_type_id,code,label,kind)
     VALUES(?,?,?,?,?)`,
  );
  insert.run('a1', 't1', 'size', 'المقاس', 'select');
  assert.throws(() => insert.run('a2', 't1', 'size', 'المقاس مرة أخرى', 'select'));
  insert.run('a3', 't1', 'color', 'اللون', 'select');
});

test('attribute kind is constrained to the documented set', () => {
  const db = freshDb();
  db.prepare(
    'INSERT INTO x7_product_types(id,name,slug,created_at_ms,updated_at_ms) VALUES(?,?,?,?,?)',
  ).run('t1', 'ملابس', 'clothing', 0, 0);
  assert.throws(() =>
    db
      .prepare(
        'INSERT INTO x7_type_attributes(id,product_type_id,code,label,kind) VALUES(?,?,?,?,?)',
      )
      .run('a1', 't1', 'x', 'X', 'colour-picker'),
  );
});

test('local phone formats normalise to E.164', () => {
  assert.equal(toE164('0501234567'), '+966501234567');
  assert.equal(toE164('+966 50 123 4567'), '+966501234567');
  assert.equal(toE164('00966501234567'), '+966501234567');
  assert.equal(toE164('501234567'), '+966501234567');
  assert.equal(toE164('+971501234567', '966'), '+971501234567');
  assert.throws(() => toE164('12'), RegistrationError);
});

test('the OTP is six digits and the hash is phone bound', () => {
  const code = generateOtp(() => 12345);
  assert.equal(code, '012345');
  const a = hashOtp('123456', '+966501234567', 'pepper');
  const b = hashOtp('123456', '+966501234568', 'pepper');
  assert.notEqual(a, b);
  assert.equal(a.length, 64);
  assert.equal(verifyOtp('123456', '+966501234567', 'pepper', a), true);
  assert.equal(verifyOtp('123456', '+966501234568', 'pepper', a), false);
  assert.equal(verifyOtp('654321', '+966501234567', 'pepper', a), false);
});

test('a code past its window or past five attempts is refused', () => {
  const now = 1_000_000;
  const base = { attempts: 0, expiresAtMs: now + OTP_TTL_MS, consumedAtMs: null, lastSentAtMs: null, sendCount: 1 };
  assert.doesNotThrow(() => assertCanAttempt(base, now));
  assert.throws(
    () => assertCanAttempt({ ...base, attempts: OTP_MAX_ATTEMPTS }, now),
    (e) => e instanceof RegistrationError && e.code === 'too_many_attempts',
  );
  assert.throws(
    () => assertCanAttempt({ ...base, expiresAtMs: now - 1 }, now),
    (e) => e instanceof RegistrationError && e.code === 'expired',
  );
  assert.throws(
    () => assertCanAttempt({ ...base, consumedAtMs: now }, now),
    (e) => e instanceof RegistrationError && e.code === 'already_consumed',
  );
});

test('resending too fast is blocked, and so is the hourly cap', () => {
  const now = 5_000_000;
  const base = { attempts: 0, expiresAtMs: null, consumedAtMs: null, lastSentAtMs: null, sendCount: 0 };
  assert.doesNotThrow(() => assertCanSend(base, now));
  assert.throws(
    () => assertCanSend({ ...base, lastSentAtMs: now - 10_000, sendCount: 1 }, now),
    (e) => e instanceof RegistrationError && e.code === 'cooldown',
  );
  assert.throws(
    () => assertCanSend({ ...base, lastSentAtMs: now - 120_000, sendCount: 5 }, now),
    (e) => e instanceof RegistrationError && e.code === 'send_limit',
  );
});

test('a credit account cannot be filed without trade name, CR number and document', () => {
  assert.doesNotThrow(() => assertCreditDocuments({ kind: 'cash' }));
  assert.throws(
    () => assertCreditDocuments({ kind: 'credit' }),
    (e) => e instanceof RegistrationError && e.code === 'missing_trade_name',
  );
  assert.throws(
    () =>
      assertCreditDocuments({
        kind: 'credit',
        tradeName: 'مؤسسة النور',
        commercialRegistrationNo: '',
        crDocumentKey: 'k',
      }),
    (e) => e instanceof RegistrationError && e.code === 'missing_cr_number',
  );
  assert.throws(
    () =>
      assertCreditDocuments({
        kind: 'credit',
        tradeName: 'مؤسسة النور',
        commercialRegistrationNo: '1010123456',
        crDocumentKey: null,
      }),
    (e) => e instanceof RegistrationError && e.code === 'missing_cr_document',
  );
  assert.doesNotThrow(() =>
    assertCreditDocuments({
      kind: 'credit',
      tradeName: 'مؤسسة النور',
      commercialRegistrationNo: '1010123456',
      crDocumentKey: 'cr/1010123456.pdf',
    }),
  );
});

test('credit approval cannot skip document review', () => {
  assert.throws(
    () =>
      nextStatus('otp_verified', 'approved', { kind: 'credit', documentsComplete: true }),
    (e) => e instanceof RegistrationError && e.code === 'illegal_transition',
  );
  assert.equal(
    nextStatus('pending_review', 'approved', { kind: 'credit', documentsComplete: true }),
    'approved',
  );
  assert.equal(
    nextStatus('otp_verified', 'approved', { kind: 'cash', documentsComplete: false }),
    'approved',
  );
  assert.throws(() =>
    nextStatus('approved', 'pending_review', { kind: 'cash', documentsComplete: true }),
  );
});

test('loyalty tiers and points follow spend', () => {
  assert.equal(tierForSpend(0), 'basic');
  assert.equal(tierForSpend(299_999), 'basic');
  assert.equal(tierForSpend(300_000), 'silver');
  assert.equal(tierForSpend(1_500_000), 'gold');
  assert.equal(tierForSpend(5_000_000), 'platinum');
  assert.equal(pointsForOrder(0), 0);
  assert.equal(pointsForOrder(999), 0);
  assert.equal(pointsForOrder(1500), 1);
  assert.equal(pointsForOrder(15_000), 15);
});

test('flat delivery charges the fee', () => {
  const quote = quoteDelivery(
    { id: 'm1', kind: 'flat', feeMinor: 1500, minDays: 1, maxDays: 3, active: true },
    { subtotalMinor: 10_000, weightG: 500 },
  );
  assert.equal(quote.feeMinor, 1500);
  assert.deepEqual(quote.etaDays, { min: 1, max: 3 });
});

test('free shipping kicks in exactly at the threshold, not one unit before', () => {
  const method = {
    id: 'm2',
    kind: 'free_over',
    feeMinor: 2500,
    freeOverMinor: 20_000,
    minDays: 1,
    maxDays: 2,
    active: true,
  };
  assert.equal(quoteDelivery(method, { subtotalMinor: 19_999, weightG: 0 }).feeMinor, 2500);
  const atThreshold = quoteDelivery(method, { subtotalMinor: 20_000, weightG: 0 });
  assert.equal(atThreshold.feeMinor, 0);
  assert.equal(atThreshold.freeShippingApplied, true);
});

test('weight pricing bills whole kilograms and never zero', () => {
  const method = {
    id: 'm3',
    kind: 'weight',
    feeMinor: 1000,
    perKgMinor: 500,
    minDays: 2,
    maxDays: 4,
    active: true,
  };
  assert.equal(quoteDelivery(method, { subtotalMinor: 0, weightG: 1 }).feeMinor, 1500);
  assert.equal(quoteDelivery(method, { subtotalMinor: 0, weightG: 1000 }).feeMinor, 1500);
  assert.equal(quoteDelivery(method, { subtotalMinor: 0, weightG: 1001 }).feeMinor, 2000);
});

test('an inactive, foreign-zone or overweight method is refused', () => {
  const base = { id: 'm', kind: 'flat', feeMinor: 100, minDays: 1, maxDays: 2 };
  assert.throws(() => quoteDelivery({ ...base, active: false }, { subtotalMinor: 1, weightG: 0 }));
  assert.throws(
    () => quoteDelivery({ ...base, active: true, zoneId: 'z1' }, { subtotalMinor: 1, weightG: 0, zoneId: 'z2' }),
    (e) => e.code === 'bad_zone',
  );
  assert.throws(
    () => quoteDelivery({ ...base, active: true, maxWeightG: 100 }, { subtotalMinor: 1, weightG: 101 }),
    (e) => e.code === 'too_heavy',
  );
});

test('pickup is always free', () => {
  const quote = quoteDelivery(
    { id: 'p', kind: 'pickup', feeMinor: 999, minDays: 0, maxDays: 1, active: true },
    { subtotalMinor: 0, weightG: 0 },
  );
  assert.equal(quote.feeMinor, 0);
});

test('the cheapest workable option wins the basket', () => {
  const methods = [
    { id: 'fast', kind: 'flat', feeMinor: 4000, minDays: 1, maxDays: 1, active: true },
    { id: 'slow', kind: 'flat', feeMinor: 1000, minDays: 3, maxDays: 5, active: true },
    { id: 'off', kind: 'flat', feeMinor: 0, minDays: 1, maxDays: 9, active: false },
  ];
  assert.equal(bestQuote(methods, { subtotalMinor: 5000, weightG: 100 })?.methodId, 'slow');
  assert.equal(bestQuote([], { subtotalMinor: 1, weightG: 1 }), null);
});

test('the shipment lifecycle only moves forward', () => {
  assert.equal(canTransition('created', 'label_issued'), true);
  assert.equal(canTransition('created', 'delivered'), false);
  assert.equal(canTransition('in_transit', 'out_for_delivery'), true);
  assert.equal(canTransition('out_for_delivery', 'delivered'), true);
  assert.doesNotThrow(() => assertTransition('picked_up', 'in_transit'));
  assert.throws(
    () => assertTransition('delivered', 'in_transit'),
    (e) => e.code === 'terminal',
  );
  assert.throws(
    () => assertTransition('created', 'in_transit'),
    (e) => e.code === 'illegal',
  );
});

test('shipment states map onto order states and Arabic labels', () => {
  assert.equal(orderStatusForShipment('delivered'), 'delivered');
  assert.equal(orderStatusForShipment('in_transit'), 'shipped');
  assert.equal(orderStatusForShipment('returned'), 'returned');
  assert.equal(orderStatusForShipment('created'), null);
  assert.equal(shipmentLabel('out_for_delivery'), 'خارج للتوصيل');
  assert.equal(shipmentLabel('delivered'), 'تم التوصيل');
});

test('061 stores a shipment with its tracking number and events', () => {
  const db = freshDb();
  db.prepare(
    `INSERT INTO x7_delivery_methods(id,company_id,name,kind,fee_minor,min_days,max_days,created_at_ms)
     VALUES(?,?,?,?,?,?,?,?)`,
  ).run('m1', 'c1', 'توصيل سريع', 'flat', 1500, 1, 2, 0);
  db.prepare(
    `INSERT INTO x7_shipments(id,order_id,method_id,status,carrier,tracking_no,fee_minor,created_at_ms,updated_at_ms)
     VALUES(?,?,?,?,?,?,?,?,?)`,
  ).run('s1', 'o1', 'm1', 'created', 'aramex', 'TRK-1', 1500, 0, 0);
  db.prepare(
    'INSERT INTO x7_shipment_events(id,shipment_id,status,note,occurred_at_ms) VALUES(?,?,?,?,?)',
  ).run('e1', 's1', 'created', 'تم الإنشاء', 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM x7_shipment_events').get().n, 1);
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO x7_shipments(id,order_id,method_id,status,created_at_ms,updated_at_ms)
         VALUES('s2','o1','m1','flying',0,0)`,
      )
      .run(),
  );
});
