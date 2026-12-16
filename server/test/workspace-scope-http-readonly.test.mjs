import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import scope from '../dist/auth/workspace-scope.js';

// Identity/permission metadata only, with existing neutral migration definitions.
// NO carts/orders/invoices/stock/journals/receipts are generated or mutated.
test('real HTTP workspace scope is current, account-bound and read-only; no ownership by matching text', async () => {
  const configured = {SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    NODE_ENV: 'test', EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true'};
  const previous = Object.fromEntries(Object.keys(configured).map(k => [k, process.env[k]]));
  Object.assign(process.env, configured);
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), {logger: false, abortOnError: false});
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({whitelist: true, transform: true}));
    await app.listen(0, '127.0.0.1');
    const db = app.get(DatabaseService).database, auth = app.get(AuthService);
    const token = await auth.register({email: 'scope-owner@example.invalid', displayName: 'Identity metadata probe', password: 'public-scope-vector-only'});
    const actor = auth.verifyAccess(token.accessToken).sub;
    const other = await auth.register({email: 'other-scope@example.invalid', displayName: 'Same display name', password: 'public-other-scope-vector'});
    const otherId = auth.verifyAccess(other.accessToken).sub;
    const input = {expectedOwnerUserId: actor, companyId: 'company-1', warehouseId: 'warehouse-company1-main', challenge: 'a'.repeat(64)};
    const read = async (extra = {}, bearer = token.accessToken) => {
      const response = await fetch((await app.getUrl()) + '/v1/auth/workspace-scope?' + new URLSearchParams({...input,...extra}),
        {headers: bearer ? {authorization: `Bearer ${bearer}`} : {}, signal: AbortSignal.timeout(15000)});
      return {status: response.status, body: await response.json(), headers: response.headers};
    };
    assert.equal((await read({}, null)).status, 401);
    assert.equal((await read()).status, 403, 'contact registration never grants company access');
    db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run(actor, 'company-1');
    db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run(actor, 'company-1', 'role-customer');
    assert.equal((await read()).status, 403, 'company membership without BOTH management permissions is insufficient');
    db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run(actor, 'company-1', 'role-admin');
    const changes = () => db.prepare('SELECT total_changes() AS n').get().n;
    const before = changes(), migrations = db.prepare('SELECT * FROM schema_migrations').all();
    const accepted = await read();
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.owner_user_id, actor);
    assert.equal(accepted.body.challenge, input.challenge);
    assert.equal(accepted.body.expected_owner_required, true);
    assert.equal(accepted.body.company.id, input.companyId);
    assert.equal(accepted.body.warehouse.id, input.warehouseId);
    assert.equal(accepted.body.warehouse.company_id, input.companyId);
    assert.match(accepted.body.authority_id, /^[a-f0-9]{64}$/);
    assert.match(accepted.body.revision, /^[a-f0-9]{64}$/);
    assert.equal(Date.parse(accepted.body.expires_at) - Date.parse(accepted.body.checked_at), 120000);
    for (const flag of ['grants_permissions','data_imported','authority_activated','phone_ownership_verified']) assert.equal(accepted.body[flag], false);
    for (const secret of ['password_hash', token.accessToken, token.refreshToken, process.env.AUTH_JWT_SECRET]) assert.equal(JSON.stringify(accepted.body).includes(secret), false);
    assert.equal((await read({challenge:'b'.repeat(64)})).body.revision, accepted.body.revision);
    assert.equal(changes(), before, 'all successful scope reads, guard and profile are read-only');
    assert.equal((await read({expectedOwnerUserId:otherId})).status, 403);
    assert.equal((await read({}, other.accessToken)).status, 403, 'token swap cannot change the expected owner');
    assert.equal((await read({expectedOwnerUserId:''})).status, 403);
    assert.equal((await read({challenge:'not-a-challenge'})).status, 400);
    assert.equal((await read({warehouseId:'warehouse-company2-main'})).status, 403);
    assert.equal((await read({companyId:'company-2',warehouseId:'warehouse-company2-main'})).status, 403);
    assert.equal((await read({companyId:'not-found'})).status, 403);
    assert.equal(changes(), before, 'rejected scope probes cannot mutate authority or audit');
    db.prepare("UPDATE warehouses SET name_ar='اسم معدل' WHERE id=?").run(input.warehouseId);
    assert.notEqual((await read()).body.revision, accepted.body.revision, 'metadata change invalidates old review');
    db.prepare("UPDATE warehouses SET is_active=0 WHERE id=?").run(input.warehouseId);
    assert.equal((await read()).status, 403);
    db.prepare("UPDATE warehouses SET is_active=1 WHERE id=?").run(input.warehouseId);
    db.prepare("DELETE FROM user_company_roles WHERE user_id=? AND role_id='role-admin'").run(actor);
    assert.equal((await read()).status, 403, 'live grants are reread, not the cached client profile');
    assert.throws(() => scope.readWorkspaceScope(db, otherId, input), e => e.getStatus() === 403);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations').all(), migrations);
    assert.ok(migrations.some(m => m.id === '079_native_definition_import'));
    for (const table of ['orders','sales_invoices','journal_entries','guest_cart_items','guest_account_links']) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    if (app) await app.close();
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
