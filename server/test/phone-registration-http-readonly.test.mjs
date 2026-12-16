import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService, MIGRATION_MANIFEST } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import contacts from '../dist/auth/contact-registration.js';

// Isolated identity metadata only; no commerce fixtures, transactions or real DB.
// Phone is a login identifier, NEVER proof of ownership or a guest merge grant.
test('phone normalization never guesses country and rejects malformed identifiers', () => {
  assert.equal(contacts.normalizeRegistrationPhone(' +962 (79) 123-4567 '), '+962791234567');
  assert.equal(contacts.normalizeRegistrationPhone('00962791234567'), '+962791234567');
  assert.equal(contacts.normalizeRegistrationPhone('0771234567'), '0771234567');
  for (const bad of ['', '+00123456789', '123', '1'.repeat(33), 'foo1234567', '+1\n2345678', '+1+2345678', null]) {
    assert.throws(() => contacts.normalizeRegistrationPhone(bad), e => e.getStatus() === 400);
  }
  assert.throws(() => contacts.registrationContact({}), e => e.getStatus() === 400);
});

test('real HTTP extends unchanged auth, profiles and sessions without contact-based identity merging', async () => {
  const configured = {SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    NODE_ENV: 'test', EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true'};
  const beforeEnv = Object.fromEntries(Object.keys(configured).map(k => [k, process.env[k]]));
  Object.assign(process.env, configured);
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), {logger: false, abortOnError: false});
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({whitelist: true, transform: true}));
    await app.listen(0, '127.0.0.1'); const root = await app.getUrl();
    const db = app.get(DatabaseService).database, auth = app.get(AuthService);
    const guestBefore = db.prepare('SELECT * FROM guest_sessions').all();
    const principalBefore = db.prepare('SELECT * FROM users').all();
    const migrationsBefore = db.prepare('SELECT * FROM schema_migrations').all();
    const post = async (route, body) => {
      const response = await fetch(root + '/v1/auth/' + route, {method: 'POST',
        headers: {'content-type': 'application/json'}, body: JSON.stringify(body), signal: AbortSignal.timeout(15000)});
      return {status: response.status, body: await response.json()};
    };
    const payload = {phone: '+962 (79) 123-4567', displayName: 'Phone contract probe', password: 'public-registration-vector-only'};
    const created = await post('register', {...payload, phoneVerified: true, isAdmin: true});
    assert.equal(created.status, 201); const userId = auth.verifyAccess(created.body.accessToken).sub;
    const profile = auth.profile(userId);
    assert.equal(profile.user.phone, '+962791234567'); assert.equal(profile.user.email, '');
    assert.equal(profile.user.display_name, payload.displayName);
    assert.match(profile.user.login_identifier, /^account-[a-f0-9-]+@login\.alaber\.invalid$/);
    assert.deepEqual(profile.companyRoles, []);
    assert.equal(profile.user.phoneVerified, undefined);
    const login = await post('login', {identifier: '00962791234567', password: payload.password});
    assert.equal(login.status, 201); assert.equal(auth.verifyAccess(login.body.accessToken).sub, userId);
    assert.notEqual(auth.verifyAccess(login.body.accessToken).sid, auth.verifyAccess(created.body.accessToken).sid);
    const repeated = await post('register', {...payload, phone: '00962791234567'});
    assert.equal(repeated.status, 409); assert.equal(repeated.body.code, 'duplicate_contact_confirmation_required');
    assert.equal(db.prepare('SELECT count(*) n FROM users').get().n, principalBefore.length + 1);
    // A deliberate duplicate retains a distinct alias, never the original ID,
    // permissions or login phone. The existing explicit acknowledgement stays.
    const separate = await post('register', {...payload, password: 'different-public-secret', allowDuplicateContact: true});
    assert.equal(separate.status, 201); const secondId = auth.verifyAccess(separate.body.accessToken).sub;
    assert.notEqual(secondId, userId); assert.equal(db.prepare('SELECT phone FROM users WHERE id=?').get(secondId).phone, null);
    assert.deepEqual(auth.profile(secondId).companyRoles, []);
    assert.equal((await post('login', {identifier: '+962791234567', password: 'different-public-secret'})).status, 401);
    assert.equal((await post('login', {identifier: separate.body.loginIdentifier, password: 'different-public-secret'})).status, 201);
    // Two unrelated phone-only contacts must not collide on empty contact email.
    assert.equal((await post('register', {...payload, phone: '+201012345678'})).status, 201);
    // Existing email registration and login are not removed or re-keyed.
    const oldStyle = await post('register', {email: 'legacy-contract@example.invalid', phone: '', displayName: 'Legacy contract', password: payload.password});
    assert.equal(oldStyle.status, 201);
    const oldId = auth.verifyAccess(oldStyle.body.accessToken).sub;
    assert.equal((await post('login', {identifier: 'legacy-contract@example.invalid', password: payload.password})).status, 201);
    assert.equal(auth.profile(oldId).user.login_identifier, 'legacy-contract@example.invalid');
    // An identifier or a client-side flag is not an authenticator.
    for (const invalid of [
      {phone: '+201055555555', displayName: 'No credential'},
      {displayName: 'No contact', password: payload.password},
      {...payload, phone: '123x45678'}, {...payload, phone: '+1\n2345678'},
      {...payload, phone: '+201055555555', password: 'short'},
    ]) assert.equal((await post('register', invalid)).status, 400);
    for (const identifier of ['+962791234567', '00962791234567', '+962 (79) 123-4567']) {
      assert.equal((await post('login', {identifier, password: 'wrong-public-value'})).status, 401);
    }
    assert.equal(db.prepare('SELECT count(DISTINCT principal_hash) n FROM login_attempts WHERE length(id)=36').get().n, 1,
      'formatting changes cannot create fresh principal rate-limit buckets');
    const race = await Promise.all([1, 2].map(() => post('register', {...payload, phone: '+201077777777'})));
    assert.deepEqual(race.map(x => x.status).sort(), [201, 409]);
    assert.equal(db.prepare("SELECT count(*) n FROM users WHERE phone='+201077777777'").get().n, 1);
    // Session revocation remains the existing refresh-family mechanism.
    const family = auth.verifyAccess(created.body.accessToken).sid;
    auth.revokeSession(userId, family, auth.verifyAccess(login.body.accessToken).sid);
    assert.throws(() => auth.verifyAccess(created.body.accessToken), e => e.getStatus() === 401);
    assert.equal(auth.verifyAccess(login.body.accessToken).sub, userId);
    assert.equal(auth.verifyAccess(separate.body.accessToken).sub, secondId);
    assert.deepEqual(db.prepare('SELECT * FROM guest_sessions').all(), guestBefore);
    assert.deepEqual(db.prepare('SELECT * FROM schema_migrations').all(), migrationsBefore);
    assert.deepEqual(migrationsBefore.map(row=>row.id).sort(), MIGRATION_MANIFEST.map(row=>row.id).sort());
    // 084 is the current tail since round 79 (083 and 084 both apply automatically).
    assert.equal(MIGRATION_MANIFEST.at(-1).id, '084_return_refund_link');
    for (const table of ['user_company_roles', 'orders', 'sales_invoices', 'journal_entries']) {
      assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n, 0);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    if (app) await app.close();
    for (const [key, value] of Object.entries(beforeEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
