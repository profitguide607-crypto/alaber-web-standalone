import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

process.env.AUTH_JWT_SECRET='search-http-secret-more-than-32-bytes-long';
process.env.SQLITE_DATABASE_PATH=':memory:';
const app=await NestFactory.create(AppModule,new FastifyAdapter(),{logger:false});
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({whitelist:true,transform:true}));
await app.init();await app.getHttpAdapter().getInstance().ready();
const http=app.getHttpAdapter().getInstance();
after(()=>app.close());
const req=(url,headers={})=>http.inject({method:'GET',url:'/v1'+url,headers});
let headers;
test('search HTTP authentication, authorization and DTO validation',async()=>{
 const unauthorized=await req('/companies/company-1/search/products');assert.equal(unauthorized.statusCode,401);
 const reg=await http.inject({method:'POST',url:'/v1/auth/register',payload:{email:'search-http@test.invalid',displayName:'Search HTTP',password:'Search-Http-Password-987!'}});
 assert.equal(reg.statusCode,201,reg.body);const body=reg.json();headers={authorization:`Bearer ${body.accessToken}`};
 const me=await req('/auth/me',headers);const user=me.json().user.id;assert.ok(user,me.body);
 const forbidden=await req('/companies/company-1/search/products',headers);assert.equal(forbidden.statusCode,403);
 const db=app.get(DatabaseService).database;
 db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(user);
 grantCompanyRole(db,user,'role-admin','company-1');
 const allowed=await req('/companies/company-1/search/products?q=test&limit=5',headers);
 assert.equal(allowed.statusCode,200,allowed.body);assert.ok(Array.isArray(allowed.json().items));
 for(const suffix of ['?limit=0','?offset=-1','?from=2026-02-30','?limit=1.5','?q='+encodeURIComponent('x'.repeat(121))]) {
  const result=await req('/companies/company-1/search/products'+suffix,headers);assert.equal(result.statusCode,400,result.body);
 }
 const other=await req('/companies/company-2/search',headers);assert.equal(other.statusCode,403);
 const wrong=await req('/companies/company-1/search/session_user',headers);assert.equal(wrong.statusCode,400);
});
test('public store endpoints do not require login and expose only approved projections',async()=>{
 const products=await req('/store/company-1/search/products?limit=5');assert.equal(products.statusCode,200,products.body);
 const details=await req('/store/company-1/search/details');assert.equal(details.statusCode,200,details.body);
 assert.ok(details.json().company);assert.equal(details.json().company.password_hash,undefined);
 const notPublic=await req('/store/company-1/search/customers');assert.equal(notPublic.statusCode,404);
});
