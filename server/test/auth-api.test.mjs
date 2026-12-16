import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';
import { installJsonApiSecurityHeaders } from '../dist/http/security-headers.js';

process.env.AUTH_JWT_SECRET = 'integration-secret-with-more-than-32-bytes';
process.env.SQLITE_DATABASE_PATH = ':memory:';

const httpSecurity = getHttpSecurityConfig({ NODE_ENV: 'test' });
const app = await NestFactory.create(
  AppModule,
  new FastifyAdapter({ bodyLimit: httpSecurity.bodyLimit }),
  { logger: false, rawBody: true },
);
installJsonApiSecurityHeaders(app.getHttpAdapter().getInstance());
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
app.enableCors(httpSecurity.cors);
await app.init();
await app.getHttpAdapter().getInstance().ready();
await app.listen(0, '127.0.0.1');
const address = app.getHttpServer().address();
const base = `http://127.0.0.1:${address.port}/v1`;

after(async () => app.close());

async function request(path, options = {}) {
  const headers = { ...options.headers };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${base}${path}`, { ...options, headers });
  const raw = await response.text();
  const body = response.headers.get('content-type')?.startsWith('text/csv')
    ? raw
    : JSON.parse(raw);
  return { response, body };
}

test('changes a password over HTTP and revokes another refresh-session family', async () => {
  const registration = await request('/auth/register', { method: 'POST', body: JSON.stringify({
    email: 'api-password-change@example.test', displayName: 'API Password Change', password: 'old-secure-password',
  }) });
  assert.equal(registration.response.status, 201);
  const currentAccess = registration.body.accessToken;
  const other = await request('/auth/login', { method: 'POST', body: JSON.stringify({
    identifier: 'api-password-change@example.test', password: 'old-secure-password',
  }) });
  assert.equal(other.response.status, 201);

  const invalidPolicy = await request('/auth/change-password', {
    method: 'POST',
    headers: { authorization: `Bearer ${currentAccess}` },
    body: JSON.stringify({ currentPassword: 'old-secure-password', newPassword: 'short' }),
  });
  assert.equal(invalidPolicy.response.status, 400);

  const changed = await request('/auth/change-password', {
    method: 'POST',
    headers: { authorization: `Bearer ${currentAccess}` },
    body: JSON.stringify({ currentPassword: 'old-secure-password', newPassword: 'new-secure-password' }),
  });
  assert.equal(changed.response.status, 201, JSON.stringify(changed.body));
  assert.deepEqual(changed.body, { status: 'password_changed' });
  assert.equal((await request('/auth/me', { headers: { authorization: `Bearer ${currentAccess}` } })).response.status, 200);
  assert.equal((await request('/auth/refresh', {
    method: 'POST', body: JSON.stringify({ refreshToken: other.body.refreshToken }),
  })).response.status, 401);
  assert.equal((await request('/auth/login', {
    method: 'POST', body: JSON.stringify({ identifier: 'api-password-change@example.test', password: 'old-secure-password' }),
  })).response.status, 401);
  assert.equal((await request('/auth/login', {
    method: 'POST', body: JSON.stringify({ identifier: 'api-password-change@example.test', password: 'new-secure-password' }),
  })).response.status, 201);
});
test('rate-limits public registration and keeps login available with explicit API security headers', async () => {
  const phone='+15550000077';
  let first;
  for(let i=0;i<5;i++) {
    const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
      email:`api-register-limit-${i}@example.test`,phone,displayName:'API Register Limit',password:'long-secure-password',
    })});
    if(i===0) first=registration;
    assert.equal(registration.response.status,i===0?201:409,JSON.stringify(registration.body));
  }
  const blocked=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'api-register-limit-blocked@example.test',phone,displayName:'API Register Limit',password:'long-secure-password',
  })});
  assert.equal(blocked.response.status,429,JSON.stringify(blocked.body));
  assert.match(blocked.body.message,/Too many registration attempts/);
  assert.equal(blocked.response.headers.get('x-content-type-options'),'nosniff');
  assert.equal(blocked.response.headers.get('x-frame-options'),'DENY');
  assert.equal(blocked.response.headers.get('referrer-policy'),'no-referrer');
  const login=await request('/auth/login',{method:'POST',body:JSON.stringify({
    identifier:'api-register-limit-0@example.test',password:'long-secure-password',
  })});
  assert.equal(login.response.status,201,JSON.stringify(login.body));
  assert.ok(first.body.accessToken);
});
