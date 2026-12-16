import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

process.env.AUTH_JWT_SECRET = 'payments-test-jwt-secret-long-enough-123456789';
process.env.SQLITE_DATABASE_PATH = ':memory:';
const security = getHttpSecurityConfig({ NODE_ENV: 'test' });
const app = await NestFactory.create(AppModule, new FastifyAdapter({ bodyLimit: security.bodyLimit }), { logger: false, rawBody: true });
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
await app.init();
await app.getHttpAdapter().getInstance().ready();
await app.listen(0, '127.0.0.1');
const address = app.getHttpServer().address();
const base = `http://127.0.0.1:${address.port}/v1`;
const db = app.get(DatabaseService).database;
after(async () => app.close());
async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, { ...options, headers: { 'content-type': 'application/json', ...options.headers } });
  const text = await response.text();
  return { response, body: text ? JSON.parse(text) : null };
}
async function register(email, displayName) {
  const { response, body } = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  assert.equal(response.status, 201, JSON.stringify(body));
  return { body, headers: { authorization: `Bearer ${body.accessToken}` } };
}

test('payments API reports retention as unconfigured, scopes customer reads, and exposes only public method fields', async () => {
  const admin = await register('payments-api-admin@example.test', 'Payments API Admin');
  const adminId = db.prepare('SELECT id FROM users WHERE email=?').get('payments-api-admin@example.test').id;
  grantCompanyRole(db, adminId, 'role-admin', 'company-1');
  const customer = await register('payments-api-customer@example.test', 'Payments API Customer');
  const customerId = db.prepare('SELECT id FROM users WHERE email=?').get('payments-api-customer@example.test').id;
  grantCompanyRole(db, customerId, 'role-customer', 'company-1');
  const customerMethods = await request('/companies/company-1/payment-methods', { headers: customer.headers });
  assert.equal(customerMethods.response.status, 200);
  assert.deepEqual(customerMethods.body, { companyId: 'company-1', retentionConfigured: false, retentionDays: null, methods: [] });
  assert.equal((await request('/companies/company-2/payment-methods', { headers: customer.headers })).response.status, 404);

  const method = await request('/companies/company-1/payment-methods', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ transferType: 'bank_transfer', publicLabel: 'Bank transfer', publicInstructions: 'Enter your transfer reference', currency: 'JOD' }) });
  assert.equal(method.response.status, 201, JSON.stringify(method.body));
  const blockedEnable = await request(`/companies/company-1/payment-methods/${method.body.id}/status`, { method: 'PATCH', headers: admin.headers, body: JSON.stringify({ isActive: true }) });
  assert.equal(blockedEnable.response.status, 409);
  const blockedProof = await request('/companies/company-1/payment-proofs', { method: 'POST', headers: customer.headers,
    body: JSON.stringify({ invoiceId: 'not-a-real-invoice', methodId: method.body.id, reference: 'bank-reference' }) });
  assert.equal(blockedProof.response.status, 409);

  const retention = await request('/companies/company-1/payment-settings/retention', { method: 'PATCH', headers: admin.headers,
    body: JSON.stringify({ retentionDays: 21 }) });
  assert.equal(retention.response.status, 200, JSON.stringify(retention.body));
  const bank = await request('/companies/company-1/bank-accounts', { method: 'POST', headers: admin.headers, body: JSON.stringify({
    code: `PT${Date.now()}`, nameAr: 'حساب اختبار', nameEn: 'Test Account', bankName: 'Test Bank', accountLast4: '4821',
  }) });
  assert.equal(bank.response.status, 201, JSON.stringify(bank.body));
  const configured = await request('/companies/company-1/payment-methods', { method: 'POST', headers: admin.headers, body: JSON.stringify({
    transferType: 'wallet_transfer', publicLabel: 'Wallet transfer', publicInstructions: 'Enter the wallet transaction reference', currency: 'JOD', bankAccountId: bank.body.id,
  }) });
  assert.equal(configured.response.status, 201, JSON.stringify(configured.body));
  const enabled = await request(`/companies/company-1/payment-methods/${configured.body.id}/status`, { method: 'PATCH', headers: admin.headers,
    body: JSON.stringify({ isActive: true }) });
  assert.equal(enabled.response.status, 200, JSON.stringify(enabled.body));
  const publicOptions = await request('/companies/company-1/payment-methods', { headers: customer.headers });
  assert.equal(publicOptions.body.retentionConfigured, true);
  assert.equal(publicOptions.body.retentionDays, 21);
  assert.equal(publicOptions.body.methods.length, 1);
  assert.deepEqual(Object.keys(publicOptions.body.methods[0]).sort(), ['currency', 'destination_name', 'id', 'public_instructions', 'public_label', 'transfer_type']);
  assert.equal(JSON.stringify(publicOptions.body).includes(bank.body.id), false);
  assert.equal((await request('/companies/company-1/payment-proofs', { headers: customer.headers })).response.status, 403);
  const customerHistory = await request('/companies/company-1/payment-proofs/mine?invoiceId=not-owned', { headers: customer.headers });
  assert.equal(customerHistory.response.status, 200);
  assert.deepEqual(customerHistory.body, []);
  assert.equal((await request('/companies/company-1/payment-proofs/mine?invoiceId=unknown', { headers: admin.headers })).response.status, 404);
  assert.equal((await request('/companies/company-1/payment-proofs/mine', { headers: customer.headers })).response.status, 400);
});
