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

// Identity/session metadata only. No products, cart lines, orders or financial fixtures.
test('expected owner mismatch is rejected before any database access or adoption callback', () => {
  const before = process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED;
  process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = 'true';
  try {
    const db = new Proxy({}, { get: () => { throw new Error('database_must_not_be_touched'); } });
    const base = { companyId: 'company-1', warehouseId: 'warehouse-company1-main',
      confirmed: true, expectedCartRevision: 'a'.repeat(64), expectedGuestRevision: 'b'.repeat(64) };
    const never = () => { throw new Error('cart_adoption_must_not_run'); };
    for (const id of [undefined, null, '', ' account-a', 'bad\nowner', 'x'.repeat(81)]) {
      assert.throws(() => bridge.linkGuestAccount(db, 'account-b', 'g'.repeat(43), 'owner-bound-op-0001',
        { ...base, expectedOwnerUserId: id }, never), e => e.getStatus() === 400);
    }
    assert.throws(() => bridge.linkGuestAccount(db, 'account-b', 'g'.repeat(43), 'owner-bound-op-0001',
      { ...base, expectedOwnerUserId: 'account-a' }, never), e => e.getStatus() === 403);
  } finally { before === undefined ? delete process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED : process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = before; }
});

test('real HTTP binds consent to expected owner, negotiates support and preserves legacy receipt hashes', async () => {
  const env = { SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    NODE_ENV: 'test', EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true', ALABER_GUEST_ACCOUNT_LINKS_ENABLED: 'true' };
  const beforeEnv = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]])); Object.assign(process.env, env);
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false, abortOnError: false });
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0, '127.0.0.1'); const root = await app.getUrl();
    const db = app.get(DatabaseService).database;
    async function req(path, { account, guest, key, body } = {}) {
      const r = await fetch(root + '/v1' + path, { method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json', ...(account ? { authorization: 'Bearer ' + account } : {}),
          ...(guest ? { 'x-guest-session': guest } : {}), ...(key ? { 'idempotency-key': key } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(12000) });
      const raw = await r.text(); return { status: r.status, body: raw ? JSON.parse(raw) : null, raw };
    }
    const scope = { companyId: 'company-1', warehouseId: 'warehouse-company1-main' };
    async function account(phone) {
      const r = await req('/auth/register', { body: { phone, displayName: 'Owner binding probe', password: 'public-owner-probe-password' } });
      assert.equal(r.status, 201); const token = r.body.accessToken;
      const profile = await req('/auth/me', { account: token }); return { token, id: profile.body.user.id };
    }
    const a = await account('+962791234571'), b = await account('+962791234572');
    const guest = (await req('/guest/sessions', { body: scope })).body.sessionToken;
    const capabilities = await req('/guest/link/capabilities', { account: a.token });
    assert.equal(capabilities.status, 200);
    assert.deepEqual(capabilities.body, { protocol: 'guest-account-link-v1', owner_contract: 'guest-link-owner-v1',
      owner_user_id: a.id, expectedOwnerUserIdRequired: true, durable_receipt_replay: true,
      grants_permissions: false, phone_ownership_verified: false });
    assert.equal((await req('/guest/link/capabilities')).status, 401);
    assert.equal((await req('/guest/link/capabilities', { guest })).status, 401);
    assert.ok(!capabilities.raw.includes(guest)); assert.ok(!capabilities.raw.includes(a.token));
    const query = '/guest/link/preview?' + new URLSearchParams(scope);
    const pa = (await req(query, { account: a.token, guest })).body;
    const pb = (await req(query, { account: b.token, guest })).body;
    assert.notEqual(pa.cartRevision, pb.cartRevision, 'existing revision already binds the account; this is defense in depth');
    const body = { ...scope, confirmed: true, expectedOwnerUserId: a.id,
      expectedCartRevision: pa.cartRevision, expectedGuestRevision: pa.guestRevision };
    const key = 'owner-contract-op-0001';
    const tables = ['guest_account_links', 'guest_cart_items', 'carts', 'cart_items', 'users', 'customers', 'user_company_roles', 'audit_log'];
    const before = Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
    assert.equal((await req('/guest/link', { account: b.token, guest, key, body })).status, 403);
    // Even revisions belonging to B cannot override explicit consent for A.
    assert.equal((await req('/guest/link', { account: b.token, guest, key,
      body: { ...body, expectedCartRevision: pb.cartRevision, expectedGuestRevision: pb.guestRevision } })).status, 403);
    for (const owner of [undefined, null, '', 123, 'bad\nowner', 'x'.repeat(81)]) {
      assert.equal((await req('/guest/link', { account: a.token, guest, key,
        body: { ...body, expectedOwnerUserId: owner } })).status, 400);
    }
    for (const t of tables) assert.deepEqual(db.prepare(`SELECT * FROM ${t}`).all(), before[t], t);
    const linked = await req('/guest/link', { account: a.token, guest, key, body });
    assert.equal(linked.status, 201); assert.equal(linked.body.owner_user_id, a.id);
    const receipt = db.prepare('SELECT * FROM guest_account_links').get();
    assert.equal(receipt.operation_id, key); assert.equal(receipt.user_id, a.id);
    const { createHash } = await import('node:crypto');
    const oldHash = createHash('sha256').update(JSON.stringify(['guest-account-link-v1', a.id,
      createHash('sha256').update(guest).digest('hex'), scope.companyId, scope.warehouseId,
      pa.cartRevision, pa.guestRevision])).digest('hex');
    assert.equal(receipt.request_hash, oldHash, 'existing hashes and persisted receipts require no migration');
    db.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(receipt.guest_session_id);
    const replay = await req('/guest/link', { account: a.token, guest, key, body });
    assert.equal(replay.status, 201); assert.deepEqual(replay.body, linked.body);
    assert.equal((await req('/guest/link', { account: b.token, guest, key, body })).status, 403);
    assert.equal(db.prepare('SELECT count(*) n FROM guest_account_links').get().n, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.guest_link'").get().n, 1);
    for (const t of ['orders', 'sales_invoices', 'journal_entries', 'cart_items']) assert.equal(db.prepare(`SELECT count(*) n FROM ${t}`).get().n, 0);
    process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED = 'false';
    assert.equal((await req('/guest/link/capabilities', { account: a.token })).status, 503);
  } finally {
    if (app) await app.close();
    for (const [k, v] of Object.entries(beforeEnv)) v === undefined ? delete process.env[k] : process.env[k] = v;
  }
});
