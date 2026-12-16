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
import verifier from '../dist/auth/password-verifier.js';

// Real HTTP and neutral in-memory identity metadata only. No business cycle,
// real workspace, account promotion, financial writes or authority acceptance.
test('Dart local verifier authenticates through real HTTP without granting administrative permission', async () => {
  const configured={SQLITE_DATABASE_PATH:':memory:',AUTH_JWT_SECRET:randomBytes(48).toString('hex'),
    NODE_ENV:'test',EMBEDDED_HOST:'false',REQUIRE_PAIRED_DEVICES:'true'};
  const previous=Object.fromEntries(Object.keys(configured).map(k=>[k,process.env[k]]));Object.assign(process.env,configured);
  let app;
  try {
    app=await NestFactory.create(AppModule,new FastifyAdapter(),{logger:false,abortOnError:false});
    app.setGlobalPrefix('v1');app.useGlobalPipes(new ValidationPipe({whitelist:true,transform:true}));
    const db=app.get(DatabaseService).database;
    const encoded=verifier.encodeLocalCredentialVerifier('{"salt":"AAECAwQFBgcICQoLDA0ODw==","hash":"HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs="}');
    db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('http-local','http-local@example.invalid',?,'Identity probe','active')").run(encoded);
    const grantsBefore=db.prepare('SELECT * FROM user_company_roles').all();
    await app.listen(0,'127.0.0.1');const root=await app.getUrl();
    const response=await fetch(root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({identifier:'http-local@example.invalid',password:'public-interop-vector-only-π'}),signal:AbortSignal.timeout(15000)});
    assert.ok([200,201].includes(response.status));const session=await response.json();
    assert.equal(app.get(AuthService).verifyAccess(session.accessToken).sub,'http-local');
    const denied=await fetch(root+'/v1/currencies/JOD',{method:'PATCH',headers:{'content-type':'application/json',authorization:'Bearer '+session.accessToken},
      body:JSON.stringify({nameAr:'اسم مرفوض',nameEn:'Not authorized'}),signal:AbortSignal.timeout(15000)});
    assert.equal(denied.status,403);
    const wrong=await fetch(root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({identifier:'http-local@example.invalid',password:'wrong-public-password'}),signal:AbortSignal.timeout(15000)});
    assert.equal(wrong.status,401);
    const failedBefore=db.prepare('SELECT count(*) n FROM login_attempts').get().n;
    let release;const held=new Promise(resolve=>{release=resolve;});
    const admitted=Array.from({length:10},()=>verifier.runCredentialKdf(async()=>{await held;}));
    try {
      const busy=await fetch(root+'/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({identifier:'http-local@example.invalid',password:'public-interop-vector-only-π'}),signal:AbortSignal.timeout(15000)});
      assert.equal(busy.status,503);
      assert.equal(db.prepare('SELECT count(*) n FROM login_attempts').get().n,failedBefore);
    } finally {release();await Promise.all(admitted);}
    assert.equal(db.prepare("SELECT password_hash FROM users WHERE id='http-local'").get().password_hash,encoded);
    assert.deepEqual(db.prepare('SELECT * FROM user_company_roles').all(),grantsBefore);
    for(const table of ['orders','sales_invoices','journal_entries'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  } finally {
    if(app)await app.close();
    for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});
