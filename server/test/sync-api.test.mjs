import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

process.env.AUTH_JWT_SECRET = 'sync-http-test-secret-with-more-than-32-bytes';
process.env.SQLITE_DATABASE_PATH = ':memory:';
const security = getHttpSecurityConfig({ NODE_ENV: 'test' });
const app = await NestFactory.create(AppModule, new FastifyAdapter({ bodyLimit: security.bodyLimit }), { logger: false, rawBody: true });
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
app.enableCors(security.cors);
await app.init();
await app.getHttpAdapter().getInstance().ready();
await app.listen(0, '127.0.0.1');
const address = app.getHttpServer().address();
const base = `http://127.0.0.1:${address.port}/v1`;
const db = app.get(DatabaseService).database;

after(async () => app.close());

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const body = JSON.parse(await response.text());
  return { response, body };
}

const registered = await request('/auth/register', {
  method: 'POST',
  body: JSON.stringify({ email: 'sync-pull-user@example.test', displayName: 'Sync Pull User', password: 'secure-password-123' }),
});
const userId = db.prepare("SELECT id FROM users WHERE email='sync-pull-user@example.test'").get().id;
grantCompanyRole(db, userId, 'role-admin', 'company-1');
const headers = { authorization: `Bearer ${registered.body.accessToken}` };

const registeredDevice = await request('/devices/register', {
  method: 'POST',
  headers,
  body: JSON.stringify({ programId: 'sync-a', deviceId: 'sync-device-a', role: 'main_server', companyId: 'company-1' }),
});
test('device registration creates its coordinator and active device through the API', () => {
  assert.equal(registeredDevice.response.status, 201, JSON.stringify(registeredDevice.body));
  assert.equal(registeredDevice.body.status, 'active');
  assert.equal(registeredDevice.body.companyId, 'company-1');
});

db.exec(`
  INSERT INTO program_coordinators(program_id,main_device_id,company_id) VALUES('sync-b','sync-device-b','company-2');
  INSERT INTO program_devices(program_id,device_id,role,main_device_id,company_id,registered_by)
    VALUES('sync-b','sync-device-b','main_server','sync-device-b','company-2','${userId}');
`);
db.prepare(`INSERT INTO sync_events(event_id,entity_type,entity_id,version,payload_json,actor_user_id,device_id,company_id)
  VALUES(?,?,?,?,?,?,?,?)`).run('sync-event-a', 'company_profile', 'profile-a', 1, JSON.stringify({ companyId: 'company-1' }), userId, 'sync-device-a', 'company-1');
db.prepare(`INSERT INTO sync_events(event_id,entity_type,entity_id,version,payload_json,actor_user_id,device_id,company_id)
  VALUES(?,?,?,?,?,?,?,?)`).run('sync-event-b', 'company_profile', 'profile-b', 1, JSON.stringify({ companyId: 'company-2' }), userId, 'sync-device-b', 'company-2');
db.prepare(`INSERT INTO sync_events(event_id,entity_type,entity_id,version,payload_json,actor_user_id,device_id,company_id)
  VALUES(?,?,?,?,?,?,?,?)`).run('sync-event-unknown', 'unmapped_secret', 'secret-1', 1, JSON.stringify({ companyId: 'company-1', secret: 'must-not-leak' }), userId, 'sync-device-a', 'company-1');
db.prepare(`INSERT INTO sync_events(event_id,entity_type,entity_id,version,payload_json,actor_user_id,device_id,company_id)
  VALUES(?,?,?,?,?,?,?,?)`).run('sync-event-address', 'address', 'address-1', 1, JSON.stringify({ recipient: 'owned by actor' }), userId, 'sync-device-a', null);

test('sync pull fails closed without a device and isolates a different-company device', async () => {
  const missingDevice = await request('/sync/pull', { headers });
  assert.equal(missingDevice.response.status, 400);
  const otherCompanyDevice = await request('/sync/pull?deviceId=sync-device-b', { headers });
  assert.equal(otherCompanyDevice.response.status, 403);
});

test('sync push requires a registered device, rejects legacy address payloads, and enforces its company scope', async () => {
  const addressOperation = {
    operationId: 'sync-push-address-0001', entityType: 'address', entityId: 'sync-address-push',
    operation: 'upsert', version: 1, requestHash: 'sync-push-address-hash-0001',
    payload: {
      id: 'sync-address-push', recipient: 'Sync User', phone: '+967700000002',
      countryCode: 'YE', city: 'Sana’a', addressLine: 'Sync test address',
    },
  };
  const unregistered = await request('/sync/push', {
    method: 'POST', headers,
    body: JSON.stringify({ deviceId: 'sync-device-unregistered', operations: [addressOperation] }),
  });
  assert.equal(unregistered.response.status, 403);

  const accepted = await request('/sync/push', {
    method: 'POST', headers,
    body: JSON.stringify({ deviceId: 'sync-device-a', operations: [addressOperation] }),
  });
  assert.equal(accepted.response.status, 400);
  assert.equal(accepted.body.message, 'address_outbox_requires_canonical_endpoint_and_legacy_review');
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_addresses WHERE id=?').get(addressOperation.entityId).n, 0);
  const warehouse = {operationId:'sync-warehouse-current-01', entityType:'warehouse',
    entityId:'sync-warehouse-current', operation:'create', version:1, requestHash:'sync-warehouse-current-hash',
    payload:{companyId:'company-1', code:'SYNC-QA-API', nameAr:'مستودع اختبار', nameEn:'Sync QA', storefrontEnabled:false}};
  const current = await request('/sync/push', {method:'POST', headers,
    body:JSON.stringify({deviceId:'sync-device-a', operations:[warehouse]})});
  assert.equal(current.response.status, 201, JSON.stringify(current.body));
  assert.equal(current.body.accepted[0].status, 'accepted');

  const crossCompany = await request('/sync/push', {
    method: 'POST', headers,
    body: JSON.stringify({
      deviceId: 'sync-device-a',
      operations: [{
        operationId: 'sync-push-other-company-0001', entityType: 'company_profile',
        entityId: 'company-2', operation: 'update', version: 1,
        requestHash: 'sync-push-other-company-hash-0001',
        payload: { companyId: 'company-2', nameAr: 'شركة ب', nameEn: 'Company B' },
      }],
    }),
  });
  assert.equal(crossCompany.response.status, 403);
});

test('sync pull returns only permitted company/user entities and suppresses unmapped types', async () => {
  const result = await request('/sync/pull?deviceId=sync-device-a', { headers });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  const ids = result.body.entities.map((entity) => entity.eventId);
  assert.ok(ids.includes('sync-event-a'));
  assert.ok(ids.includes('sync-event-address'));
  assert.ok(!ids.includes('sync-event-b'));
  assert.ok(!ids.includes('sync-event-unknown'));
});

test('authorized company profile sync commits once with its audit and event', async () => {
  const company = (id) => db.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get(id);
  const before = company('company-1');
  const other = company('company-2');
  const operation = {
    operationId: 'sync-profile-atomic-0001', entityType: 'company_profile', entityId: 'company-1',
    operation: 'update', version: 1, requestHash: 'sync-profile-atomic-hash-0001',
    payload: { companyId: 'company-1', nameAr: 'شركة المزامنة', nameEn: 'Profile sync fixture' },
  };
  const push = () => request('/sync/push', { method:'POST', headers,
    body: JSON.stringify({ deviceId:'sync-device-a', operations:[operation] }) });
  const count = (table, where, ...values) => db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get(...values).n;
  db.exec(`CREATE TEMP TRIGGER reject_profile_sync_event BEFORE INSERT ON sync_events
    WHEN NEW.entity_type='company_profile' AND NEW.entity_id='company-1'
    BEGIN SELECT RAISE(ABORT,'test event storage unavailable'); END;`);
  try {
    assert.equal((await push()).response.status, 500);
    assert.deepEqual(company('company-1'), before);
    assert.equal(count('audit_log', 'action=? AND entity_id=?', 'company.profile_updated', 'company-1'), 0);
    assert.equal(count('sync_push_idempotency', 'operation_id=?', operation.operationId), 0);
  } finally { db.exec('DROP TRIGGER reject_profile_sync_event'); }
  const accepted = await push();
  assert.equal(accepted.response.status, 201, JSON.stringify(accepted.body));
  assert.equal(accepted.body.accepted[0].status, 'accepted');
  assert.deepEqual((await push()).body.accepted, accepted.body.accepted);
  assert.equal(company('company-1').name_en, operation.payload.nameEn);
  assert.deepEqual(company('company-2'), other);
  assert.equal(count('audit_log', 'action=? AND entity_id=?', 'company.profile_updated', 'company-1'), 1);
  assert.equal(count('sync_events', 'entity_type=? AND entity_id=? AND company_id=?', 'company_profile', 'company-1', 'company-1'), 1);
});
