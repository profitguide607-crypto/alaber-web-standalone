import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';

// Bounded, authorized negative probes against a real loopback HTTP listener.
// Fresh neutral schema only. No real workspace/accounts, commercial request or
// server test fixture that creates invoices, stock, payments or journals.
test('real HTTP rejects forged authorization, route injection, hostile CORS and oversized input without data mutation', async () => {
  const configured = { SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    EMBEDDED_HOST: 'false', REQUIRE_PAIRED_DEVICES: 'true', CORS_ORIGINS: 'https://owner.invalid', NODE_ENV: 'test' };
  const before = Object.fromEntries(Object.keys(configured).map(key => [key, process.env[key]]));
  Object.assign(process.env, configured);
  let app;
  try {
    const security = getHttpSecurityConfig(process.env);
    app = await NestFactory.create(AppModule, new FastifyAdapter({ bodyLimit: security.bodyLimit }), { logger: false, abortOnError: false });
    app.setGlobalPrefix('v1'); app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    app.enableCors(security.cors); await app.listen(0, '127.0.0.1');
    const root = await app.getUrl(); const db = app.get(DatabaseService).database;
    const count = table => db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
    const auditBefore = count('audit_log'); const currenciesBefore = count('currencies');
    const unsigned = Buffer.from(JSON.stringify({alg:'none',typ:'JWT'})).toString('base64url')+'.'+
      Buffer.from(JSON.stringify({sub:'owner',role:'admin',exp:9999999999})).toString('base64url')+'.';
    const attempts = [
      ['/v1/currencies/JOD','PATCH',{},null],
      ['/v1/currencies/JOD','PATCH',{nameAr:'unauthorized',nameEn:'unauthorized'},'Bearer '+unsigned],
      ['/v1/currencies/JOD','PATCH',{minorUnit:0,code:'USD'},'Bearer invalid.invalid.invalid'],
      ['/v1/currencies/JOD%27%20OR%201%3D1--','PATCH',{nameAr:'injection',nameEn:'injection'},null],
      ['/v1/devices/pairing/invitations','POST',{companyId:'another-company',role:'main_server'},null],
      ['/v1/sync/resolve','POST',{conflictId:'unknown',resolution:'local',deviceId:'another-device'},null],
    ];
    for (const [path,method,body,authorization] of attempts) {
      const response = await fetch(root+path,{method,headers:{'content-type':'application/json',...(authorization?{authorization}:{})},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
      assert.ok([401,403].includes(response.status),path+' '+response.status);
      const text=await response.text(); assert.ok(!text.includes(configured.AUTH_JWT_SECRET));
      assert.ok(!/PRIVATE KEY|node_modules|at .*\.service/.test(text));
    }
    const oversized = await fetch(root+'/v1/currencies',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({nameAr:'x'.repeat(1024*1024+1)}),signal:AbortSignal.timeout(10000)});
    assert.equal(oversized.status,413);
    const hostileOrigin=await fetch(root+'/v1/currencies',{headers:{origin:'https://attacker.invalid'},signal:AbortSignal.timeout(10000)});
    assert.equal(hostileOrigin.headers.get('access-control-allow-origin'),null);
    const malformed=await fetch(root+'/v1/currencies',{method:'POST',headers:{'content-type':'application/json'},body:'{"code":',signal:AbortSignal.timeout(10000)});
    assert.equal(malformed.status,400);
    for(const table of ['orders','sales_invoices','journal_entries'])assert.equal(count(table),0);
    assert.equal(count('audit_log'),auditBefore);assert.equal(count('currencies'),currenciesBefore);
  } finally {
    if(app)await app.close();
    for(const [key,value]of Object.entries(before)){
      if(value===undefined)delete process.env[key];else process.env[key]=value;
    }
  }
});
