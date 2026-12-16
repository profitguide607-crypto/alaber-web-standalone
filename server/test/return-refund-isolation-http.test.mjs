// Round 84 / LEGACY-R23-03 — isolation at the HTTP surface.
// Real Nest application (AppModule), real JWT from /v1/auth/register, real guards and roles,
// real service and real migrated SQLite. No service stub, no raised permission, no guard bypass.
// Only the pre-existing order/receipt rows are seeded directly, because the proof is about the
// HTTP surface of the return path (controller + AccessTokenGuard + service + DB), and a full
// checkout would add capacity/pricing constraints unrelated to cross-company isolation.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { app, request } from './api-http-fixture.mjs';

after(async () => app.close());

const register = async (email, displayName) => {
  const res = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  assert.equal(res.response.status, 201, JSON.stringify(res.body));
  return res.body.accessToken;
};

test('isolation over HTTP: a company-B employee cannot read or review a company-A return request', async () => {
  const db = app.get(DatabaseService).database;
  const tokenA = await register('r84-owner-a@example.test', 'R84 Owner A');
  const tokenB = await register('r84-staff-b@example.test', 'R84 Staff B');
  const ownerA = db.prepare("SELECT id FROM users WHERE email='r84-owner-a@example.test'").get().id;
  const staffB = db.prepare("SELECT id FROM users WHERE email='r84-staff-b@example.test'").get().id;
  grantCompanyRole(db, staffB, 'role-admin', 'company-2');
  // Delivered order + confirmed receipt for company A (schema-validated, see R84 audit).
  db.prepare("INSERT INTO orders(id,company_id,user_id,order_number,address_snapshot,status,currency,subtotal_minor,total_minor,idempotency_key,warehouse_id,source_type) VALUES('r84-order-a','company-1',?,'R84-ORDER-A','{}','delivered','YER',1000,1000,'r84-order-key-a','warehouse-company1-main','manual_admin')").run(ownerA);
  db.prepare("INSERT INTO customer_order_receipts(order_id,company_id,mode,created_at) VALUES('r84-order-a','company-1','paid','2026-11-24T00:00:00.000Z')").run();
  const created = await request('/orders/r84-order-a/return-requests', { method: 'POST',
    headers: { authorization: `Bearer ${tokenA}` }, body: JSON.stringify({ reason: 'المنتج وصل تالفًا ويحتاج إرجاعًا موثقًا' }) });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const requestId = created.body.id;
  assert.ok(requestId);
  // (1) read from another company
  const read = await request('/orders/r84-order-a/return-requests', { headers: { authorization: `Bearer ${tokenB}` } });
  // (2) review from another company
  const review = await request(`/companies/company-1/return-requests/${requestId}/review`, { method: 'POST',
    headers: { authorization: `Bearer ${tokenB}` },
    body: JSON.stringify({ state: 'rejected', note: 'رفض من شركة أخرى غير مصرح', expectedRevision: 0 }) });
  assert.ok([403, 404].includes(read.response.status), `read status=${read.response.status}`);
  assert.ok([403, 404].includes(review.response.status), `review status=${review.response.status}`);
  assert.equal(read.response.status, 403);
  assert.equal(review.response.status, 403);
  // No write happened, and company B's audit trail holds nothing about the company-A request.
  assert.equal(db.prepare('SELECT count(*) n FROM customer_return_request_decisions WHERE request_id=?').get(requestId).n, 0);
  assert.equal(db.prepare('SELECT count(*) n FROM audit_log WHERE actor_user_id=? AND (entity_id=? OR metadata_json LIKE ?)').get(staffB, requestId, '%company-1%').n, 0);
  // The owning company's own token still works: the denial is scoped, not a blanket failure.
  const ownerRead = await request('/orders/r84-order-a/return-requests', { headers: { authorization: `Bearer ${tokenA}` } });
  assert.equal(ownerRead.response.status, 200);
  assert.equal(ownerRead.body.length, 1);
  assert.equal(ownerRead.body[0].id, requestId);
});
