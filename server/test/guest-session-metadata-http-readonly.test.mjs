import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';

// Real HTTP over loopback, isolated identity/session metadata only. No product,
// cart, order, invoice, payment, stock or journal rows are manufactured.
test('existing guest transport exposes bounded revocable metadata without creating accounts or permissions', async () => {
  const env = { SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    NODE_ENV: 'test', EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true' };
  const beforeEnv = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  Object.assign(process.env, env);
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false, abortOnError: false });
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.listen(0, '127.0.0.1'); const root = await app.getUrl();
    const db = app.get(DatabaseService).database;
    const tables = ['users', 'customers', 'user_company_roles', 'refresh_sessions', 'orders',
      'sales_invoices', 'journal_entries', 'guest_cart_items', 'guest_account_links', 'schema_migrations'];
    const before = Object.fromEntries(tables.map(t => [t, db.prepare(`SELECT * FROM ${t}`).all()]));
    const get = async (token, extraHeaders = {}) => {
      const r = await fetch(root + '/v1/guest/sessions', { headers: {
        ...(token ? { 'x-guest-session': token } : {}), ...extraHeaders,
      }, signal: AbortSignal.timeout(10000) });
      return { status: r.status, raw: await r.text() };
    };
    const created = await fetch(root + '/v1/guest/sessions', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ companyId: 'company-1', warehouseId: 'warehouse-company1-main',
        localPrincipalId: 'guest:forged-local-identity', phoneVerified: true, isAdmin: true }),
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(created.status, 201); const credential = await created.json();
    assert.match(credential.sessionToken, /^[A-Za-z0-9_-]{43}$/);
    assert.match(credential.guestSessionId, /^[a-f0-9-]{36}$/);
    const tokenHash = createHash('sha256').update(credential.sessionToken).digest('hex');
    const saved = db.prepare('SELECT * FROM guest_sessions WHERE token_hash=?').get(tokenHash);
    assert.equal(credential.guestSessionId, saved.id);
    assert.ok(!JSON.stringify(saved).includes(credential.sessionToken));
    const valid = await get(credential.sessionToken);
    assert.equal(valid.status, 200);
    assert.deepEqual(JSON.parse(valid.raw), { guestSessionId: saved.id,
      companyId: credential.companyId, warehouseId: credential.warehouseId,
      expiresAt: credential.expiresAt, phone_ownership_verified: false, grants_permissions: false });
    assert.ok(!valid.raw.includes(credential.sessionToken));
    assert.ok(!valid.raw.includes('forged-local-identity'));
    assert.equal((await get()).status, 403);
    assert.equal((await get(randomBytes(32).toString('base64url'))).status, 403);
    // A forged account header cannot change the bearer-owned guest scope.
    assert.deepEqual(await get(credential.sessionToken, { authorization: 'Bearer fake-account' }), valid);
    db.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(saved.id);
    const expired = await get(credential.sessionToken); assert.equal(expired.status, 403);
    assert.ok(!expired.raw.includes(credential.sessionToken));
    for (const table of tables) assert.deepEqual(db.prepare(`SELECT * FROM ${table}`).all(), before[table], table);
    for (const table of ['orders', 'sales_invoices', 'journal_entries', 'guest_cart_items', 'guest_account_links']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0, table);
    }
  } finally {
    if (app) await app.close();
    for (const [k, v] of Object.entries(beforeEnv)) v === undefined ? delete process.env[k] : process.env[k] = v;
  }
});
