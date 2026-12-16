import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import bridge from '../dist/commerce/guest-account-link.js';

// Actual HTTP, isolated identities and EMPTY guest/cart metadata only.
// Never manufacture products, orders, payments, stock, invoices or journals.
test('review plan preserves IDs and sums only reviewed bounded cart quantities', () => {
  const account = [{variant_id: 'existing-variant-a', quantity: 2}];
  const guest = [{variant_id: 'existing-variant-a', quantity: 3}, {variant_id: 'existing-variant-b', quantity: 1}];
  const before = JSON.stringify([account, guest]);
  assert.deepEqual(bridge.planGuestCartMerge(account, guest), [
    {variant_id: 'existing-variant-a', quantity: 5}, {variant_id: 'existing-variant-b', quantity: 1}]);
  assert.equal(JSON.stringify([account, guest]), before);
  for (const rows of [[{variant_id: 'x', quantity: 0}], [{variant_id: 'x', quantity: 101}],
    [{variant_id: 'x', quantity: 1}, {variant_id: 'x', quantity: 1}], [{variant_id: 'x', quantity: 1.5}]]) {
    assert.throws(() => bridge.planGuestCartMerge([], rows), e => e.getStatus() === 409);
  }
  assert.throws(() => bridge.planGuestCartMerge([{variant_id: 'x', quantity: 99}], [{variant_id: 'x', quantity: 2}]),
    e => e.getStatus() === 409);
});

test('authenticated guest ownership link is scoped, consented, atomic, idempotent and does not grant privileges', async () => {
  const env = {SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    NODE_ENV: 'test', EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true', ALABER_GUEST_ACCOUNT_LINKS_ENABLED: 'true'};
  const before = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]])); Object.assign(process.env, env);
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), {logger: false, abortOnError: false});
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({whitelist: true, transform: true}));
    await app.listen(0, '127.0.0.1'); const root = await app.getUrl();
    const db = app.get(DatabaseService).database;
    const queryPlan = db.prepare('EXPLAIN QUERY PLAN ' + bridge.LINKED_ACCOUNT_ORDERS_SQL).all('plan-identity', 'plan-identity');
    assert.ok(!queryPlan.some(row => /SCAN (?:orders|linked|o)\b/i.test(row.detail)), 'history uses owner/guest indexes, not all orders');
    assert.ok(queryPlan.some(row => /SEARCH linked.*guest_session_id/i.test(row.detail)));
    async function request(path, {method = 'GET', account, guest, key, body} = {}) {
      const r = await fetch(root + '/v1' + path, {method, headers: {'content-type': 'application/json',
        ...(account ? {authorization: 'Bearer ' + account} : {}), ...(guest ? {'x-guest-session': guest} : {}),
        ...(key ? {'idempotency-key': key} : {})}, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000)});
      const text = await r.text(); return {status: r.status, body: text ? JSON.parse(text) : null, raw: text};
    }
    const scope = {companyId: 'company-1', warehouseId: 'warehouse-company1-main'};
    const query = '/guest/link/preview?' + new URLSearchParams(scope);
    const register = async (phone) => {
      const r = await request('/auth/register', {method: 'POST', body: {phone, displayName: 'Identity metadata probe', password: 'public-only-test-password'}});
      assert.equal(r.status, 201); return r.body.accessToken;
    };
    const a = await register('+962791234561'), b = await register('+962791234562');
    const makeGuest = async () => {
      const r = await request('/guest/sessions', {method: 'POST', body: scope}); assert.equal(r.status, 201); return r.body.sessionToken;
    };
    const token = await makeGuest();
    const beforeUsers = db.prepare('SELECT * FROM users ORDER BY id').all();
    const beforeCustomers = db.prepare('SELECT * FROM customers ORDER BY id').all();
    const beforeRoles = db.prepare('SELECT * FROM user_company_roles').all();
    delete process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED;
    assert.equal((await request(query, {account: a, guest: token})).status, 503);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 0);
    process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = 'true';
    assert.equal((await request(query, {guest: token})).status, 401);
    assert.equal((await request(query, {account: a})).status, 403);
    assert.equal((await request(query, {account: a, guest: randomBytes(32).toString('base64url')})).status, 403);
    assert.equal((await request('/guest/link/preview?companyId=company-2&warehouseId=warehouse-company2-main', {account: a, guest: token})).status, 403);
    assert.equal((await request(query, {account: a, guest: token + "' OR 1=1"})).status, 403);
    const preview = await request(query, {account: a, guest: token}); assert.equal(preview.status, 200);
    assert.equal(preview.body.phone_ownership_verified, false); assert.equal(preview.body.grants_permissions, false);
    assert.equal(preview.body.guest_item_count, 0); assert.equal(preview.body.guest_order_count, 0);
    const command = {...scope, confirmed: true, expectedOwnerUserId: preview.body.owner_user_id, expectedCartRevision: preview.body.cartRevision, expectedGuestRevision: preview.body.guestRevision};
    const key = 'guest-link-op-0000001';
    assert.equal((await request('/guest/link', {method: 'POST', guest: token, key, body: command})).status, 401);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, body: command})).status, 400);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: {...command, confirmed: false}})).status, 400);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: {...command, expectedGuestRevision: '0'.repeat(64)}})).status, 409);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: {...command, expectedCartRevision: '0'.repeat(64)}})).status, 409);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 0);
    // An audit failure must roll back the ownership edge too; no success-by-UI.
    db.exec("CREATE TEMP TRIGGER abort_identity_audit BEFORE INSERT ON audit_log WHEN NEW.action='identity.guest_link' BEGIN SELECT RAISE(ABORT,'public_audit_probe'); END");
    const failed = await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: command});
    assert.equal(failed.status, 500); assert.ok(!failed.raw.includes(token));
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 0);
    assert.equal((await request('/guest/cart', {guest: token})).status, 200);
    db.exec('DROP TRIGGER abort_identity_audit');
    const linked = await request('/guest/link', {method: 'POST', account: a, guest: token, key,
      body: {...command, userId: 'forged-owner', phoneVerified: true, role: 'admin'}});
    assert.equal(linked.status, 201); assert.equal(linked.body.linked, true);
    assert.equal(linked.body.guest_session_id, preview.body.guest_session_id);
    assert.equal(linked.body.owner_user_id, preview.body.owner_user_id);
    assert.equal(linked.body.phone_ownership_verified, false);
    assert.equal(linked.body.grants_permissions, false);
    const auditCount = db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.guest_link'").get().n;
    const replay = await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: command});
    assert.equal(replay.status, 201); assert.deepEqual(replay.body, linked.body);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.guest_link'").get().n, auditCount);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, key: 'guest-link-op-0000002', body: command})).status, 409);
    assert.equal((await request('/guest/link', {method: 'POST', account: b, guest: token, key, body: command})).status, 403);
    assert.equal((await request('/guest/cart', {guest: token})).status, 403);
    assert.equal((await request('/guest/sessions', {guest: token})).status, 403);
    assert.equal((await request(query, {account: a, guest: token})).status, 403);
    assert.equal((await request('/guest/orders/unknown', {guest: token})).status, 403);
    assert.equal((await request('/orders/unknown', {account: b})).status, 404);
    assert.deepEqual((await request('/orders', {account: a})).body, []);
    assert.deepEqual(db.prepare('SELECT * FROM users ORDER BY id').all(), beforeUsers);
    assert.deepEqual(db.prepare('SELECT * FROM customers ORDER BY id').all(), beforeCustomers);
    assert.deepEqual(db.prepare('SELECT * FROM user_company_roles').all(), beforeRoles);
    const saved = db.prepare('SELECT * FROM guest_account_links').get();
    assert.ok(!JSON.stringify(saved).includes(token));
    assert.throws(() => db.prepare('UPDATE guest_account_links SET user_id=user_id').run(), /immutable/);
    assert.throws(() => db.prepare('DELETE FROM guest_account_links').run(), /immutable/);
    // Expired acknowledged operation is replayable only to its same account;
    // it never re-enables the old guest bearer or creates a second audit event.
    db.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(saved.guest_session_id);
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: token, key, body: command})).status, 201);
    assert.equal((await request('/guest/cart', {guest: token})).status, 403);
    await makeGuest(); // expired linked row cannot break guest cleanup or be deleted.
    assert.equal(db.prepare('SELECT count(*) n FROM guest_sessions WHERE id=?').get(saved.guest_session_id).n, 1);
    const expired = await makeGuest();
    db.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE token_hash=?")
      .run((await import('node:crypto')).createHash('sha256').update(expired).digest('hex'));
    assert.equal((await request(query, {account: a, guest: expired})).status, 403);
    const retryToken = await makeGuest();
    const fresh = (await request(query, {account: a, guest: retryToken})).body;
    const freshCommand = {...scope, confirmed: true, expectedOwnerUserId: fresh.owner_user_id, expectedCartRevision: fresh.cartRevision, expectedGuestRevision: fresh.guestRevision};
    assert.equal((await request('/guest/link', {method: 'POST', account: a, guest: retryToken, key, body: freshCommand})).status, 409);
    // Competing account claims serialize: exactly one owner, never a union.
    const competingToken = await makeGuest();
    const pa = (await request(query, {account: a, guest: competingToken})).body;
    const pb = (await request(query, {account: b, guest: competingToken})).body;
    const race = await Promise.all([
      request('/guest/link', {method: 'POST', account: a, guest: competingToken, key: 'guest-race-op-account-a', body: {...scope, confirmed: true, expectedOwnerUserId: pa.owner_user_id, expectedCartRevision: pa.cartRevision, expectedGuestRevision: pa.guestRevision}}),
      request('/guest/link', {method: 'POST', account: b, guest: competingToken, key: 'guest-race-op-account-b', body: {...scope, confirmed: true, expectedOwnerUserId: pb.owner_user_id, expectedCartRevision: pb.cartRevision, expectedGuestRevision: pb.guestRevision}}),
    ]);
    assert.deepEqual(race.map(x => x.status).sort(), [201, 403]);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links WHERE guest_session_id=?').get(pa.guest_session_id).n, 1);
    for (const table of ['products', 'orders', 'sales_invoices', 'journal_entries', 'cart_items']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    if (app) await app.close();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
