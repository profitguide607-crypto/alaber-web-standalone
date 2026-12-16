import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { ensureCompanyCustomer } from '../dist/accounting/customer-identity.js';
import { after, test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService } from '../dist/database.service.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';

process.env.AUTH_JWT_SECRET = 'integration-secret-with-more-than-32-bytes';
process.env.SQLITE_DATABASE_PATH = ':memory:';
const httpSecurity = getHttpSecurityConfig({ NODE_ENV: 'test' });
const app = await NestFactory.create(AppModule, new FastifyAdapter({ bodyLimit: httpSecurity.bodyLimit }), { logger: false, rawBody: true });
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
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const raw = await response.text();
  const body = JSON.parse(raw);
  return { response, body };
}

test('role assignment requires company management context and records companyId in its audit event', async () => {
  const db=app.get(DatabaseService).database;
  const admin=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'role-context-admin@example.test',displayName:'Role Context Admin',password:'secure-password-123',
  })});
  const adminId=db.prepare("SELECT id FROM users WHERE email='role-context-admin@example.test'").get().id;
  grantCompanyRole(db,adminId,'role-admin');
  const target=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'role-context-target@example.test',displayName:'Role Context Target',password:'secure-password-123',
  })});
  const targetId=db.prepare("SELECT id FROM users WHERE email='role-context-target@example.test'").get().id;
  const headers={authorization:`Bearer ${admin.body.accessToken}`};
  const denied=await request(`/companies/company-1/users/${targetId}/roles`,{
    method:'POST',headers,body:JSON.stringify({roleCode:'accountant'}),
  });
  assert.equal(denied.response.status,404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id=?').get(targetId,'company-1').n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_company_roles WHERE user_id=?').get(targetId).n,0);
  const deniedAudit=db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='identity.role_grant_denied' AND entity_id=?").get(targetId);
  assert.equal(deniedAudit.actor_user_id,adminId);
  assert.deepEqual(JSON.parse(deniedAudit.metadata_json),{companyId:'company-1',targetUserId:targetId,result:'active_member_not_found',roleCode:'accountant'});
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(targetId);
  const assigned=await request(`/companies/company-1/users/${targetId}/roles`,{
    method:'POST',headers,body:JSON.stringify({roleCode:'accountant'}),
  });
  assert.equal(assigned.response.status,201,JSON.stringify(assigned.body));
  assert.equal(assigned.body.companyId,'company-1');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-accountant'").get(targetId).n,1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-2' AND role_id='role-accountant'").get(targetId).n,0);
  const targetHeaders={authorization:`Bearer ${target.body.accessToken}`};
  assert.equal((await request('/companies/company-1/accounts',{headers:targetHeaders})).response.status,200);
  assert.equal((await request('/companies/company-2/accounts',{headers:targetHeaders})).response.status,403);
  const audit=db.prepare("SELECT metadata_json FROM audit_log WHERE action='identity.role_granted' AND entity_id=?").get(targetId);
  assert.deepEqual(JSON.parse(audit.metadata_json),{companyId:'company-1',targetUserId:targetId,roleCode:'accountant',result:'granted'});
  const otherCompany=await request(`/companies/company-2/users/${targetId}/roles`,{
    method:'POST',headers,body:JSON.stringify({roleCode:'accountant'}),
  });
  assert.equal(otherCompany.response.status,403);
});

test('company member listing returns only active members and permissions in the requested company', async () => {
  const db=app.get(DatabaseService).database;
  const manager=await request('/auth/register',{method:'POST',body:JSON.stringify({email:'member-list-manager@example.test',displayName:'Member List Manager',password:'secure-password-123'})});
  const managerId=db.prepare("SELECT id FROM users WHERE email='member-list-manager@example.test'").get().id;
  grantCompanyRole(db,managerId,'role-admin','company-1');
  const member=await request('/auth/register',{method:'POST',body:JSON.stringify({email:'member-list-target@example.test',displayName:'Member List Target',password:'secure-password-123'})});
  const memberId=db.prepare("SELECT id FROM users WHERE email='member-list-target@example.test'").get().id;
  grantCompanyRole(db,memberId,'role-accountant','company-1');
  grantCompanyRole(db,memberId,'role-credit-manager','company-2');
  const inactive=await request('/auth/register',{method:'POST',body:JSON.stringify({email:'member-list-inactive@example.test',displayName:'Inactive Member',password:'secure-password-123'})});
  const inactiveId=db.prepare("SELECT id FROM users WHERE email='member-list-inactive@example.test'").get().id;
  grantCompanyRole(db,inactiveId,'role-accountant','company-1');
  db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(inactiveId);
  const headers={authorization:`Bearer ${manager.body.accessToken}`};
  const result=await request('/companies/company-1/users',{headers});
  assert.equal(result.response.status,200,JSON.stringify(result.body));
  const row=result.body.find(item=>item.id===memberId);
  assert.equal(row.email,'member-list-target@example.test');
  assert.equal(row.displayName,'Member List Target');
  assert.equal(row.status,'active');
  assert.ok(row.membershipGrantedAt);
  assert.deepEqual(row.roles,['accountant']);
  assert.equal(new Set(row.permissions).size,row.permissions.length);
  assert.deepEqual(row.permissions,[...row.permissions].sort());
  assert.ok(row.permissions.includes('accounting:read'));
  assert.equal(row.permissions.includes('customers:credit:approve'),false);
  assert.equal(result.body.some(item=>item.id===inactiveId),false);
  const noManage=await request('/companies/company-1/users',{headers:{authorization:`Bearer ${member.body.accessToken}`}});
  assert.equal(noManage.response.status,403);
  const otherCompany=await request('/companies/company-2/users',{headers});
  assert.equal(otherCompany.response.status,403);
  const anonymous=await request('/companies/company-1/users');
  assert.equal(anonymous.response.status,401);
});

test('credit applications and decisions stay attached to the selected company customer row', async () => {
  const db=app.get(DatabaseService).database;
  const applicant=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'credit-scope-applicant@example.test',displayName:'Credit Scope Applicant',password:'secure-password-123',
  })});
  const applicantId=db.prepare("SELECT id FROM users WHERE email='credit-scope-applicant@example.test'").get().id;
  grantCompanyRole(db,applicantId,'role-customer','company-1');
  const applicantHeaders={authorization:`Bearer ${applicant.body.accessToken}`};
  const crossCompanyRequest=await request('/companies/company-2/credit-applications',{method:'POST',headers:applicantHeaders,
    body:JSON.stringify({requestedLimitMinor:5000,businessName:'Another Company Trading'})});
  assert.equal(crossCompanyRequest.response.status,404);
  const denialAudit=db.prepare("SELECT actor_user_id,metadata_json FROM audit_log WHERE action='customer.credit_application_denied' AND entity_id=?").get(applicantId);
  assert.equal(denialAudit.actor_user_id,applicantId);
  assert.deepEqual(JSON.parse(denialAudit.metadata_json),{companyId:'company-2',result:'membership_required'});
  const applied=await request('/companies/company-1/credit-applications',{
    method:'POST',headers:applicantHeaders,
    body:JSON.stringify({requestedLimitMinor:5000,businessName:'Scope Test Trading'}),
  });
  assert.equal(applied.response.status,201,JSON.stringify(applied.body));
  const customerA=db.prepare('SELECT id,credit_status FROM customers WHERE company_id=? AND user_id=?').get('company-1',applicantId);
  assert.equal(customerA.credit_status,'pending');
  assert.equal(db.prepare('SELECT count(*) AS n FROM credit_applications WHERE customer_id=?').get(customerA.id).n,1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE company_id=? AND user_id=?').get('company-2',applicantId).n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM credit_applications WHERE customer_id IN (SELECT id FROM customers WHERE company_id=? AND user_id=?)').get('company-2',applicantId).n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customer_credit_profiles WHERE customer_id IN (SELECT id FROM customers WHERE company_id=? AND user_id=?)').get('company-2',applicantId).n,0);
  const unrelated=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'credit-scope-unrelated@example.test',displayName:'Credit Scope Unrelated',password:'secure-password-123',
  })});
  const unrelatedId=db.prepare("SELECT id FROM users WHERE email='credit-scope-unrelated@example.test'").get().id;
  const noMembership=await request('/companies/company-1/credit-applications',{method:'POST',
    headers:{authorization:`Bearer ${unrelated.body.accessToken}`},
    body:JSON.stringify({requestedLimitMinor:5000,businessName:'No Membership Trading'})});
  assert.equal(noMembership.response.status,404);
  assert.equal(db.prepare('SELECT count(*) AS n FROM credit_applications WHERE customer_id IN (SELECT id FROM customers WHERE user_id=?)').get(unrelatedId).n,0);

  const reviewer=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'credit-scope-reviewer@example.test',displayName:'Credit Scope Reviewer',password:'secure-password-123',
  })});
  const reviewerId=db.prepare("SELECT id FROM users WHERE email='credit-scope-reviewer@example.test'").get().id;
  grantCompanyRole(db,reviewerId,'role-credit-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-2')").run(reviewerId);
  const headers={authorization:`Bearer ${reviewer.body.accessToken}`};
  const decision={decision:'approved',limitMinor:4000,termsDays:30};
  const crossCompany=await request(`/companies/company-2/credit-applications/${applied.body.id}/decision`,{
    method:'POST',headers,body:JSON.stringify(decision),
  });
  assert.equal(crossCompany.response.status,404);
  const decisionDenied=db.prepare("SELECT actor_user_id,entity_id,metadata_json FROM audit_log WHERE action='customer.credit_decision_denied' AND entity_id=?").get(applied.body.id);
  assert.equal(decisionDenied.actor_user_id,reviewerId);
  assert.deepEqual(JSON.parse(decisionDenied.metadata_json),{companyId:'company-2',result:'scope_not_authorized'});
  const correctCompany=await request(`/companies/company-1/credit-applications/${applied.body.id}/decision`,{
    method:'POST',headers,body:JSON.stringify(decision),
  });
  assert.equal(correctCompany.response.status,201,JSON.stringify(correctCompany.body));
  assert.equal(db.prepare('SELECT credit_status FROM customers WHERE id=?').get(customerA.id).credit_status,'approved');
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE company_id=? AND user_id=?').get('company-2',applicantId).n,0);
});

test('customer directory conceals unlinked rows and reveals them only after company membership', async () => {
  const db=app.get(DatabaseService).database;
  const accountant=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'directory-accountant@example.test',displayName:'Directory Accountant',password:'secure-password-123',
  })});
  const accountantId=db.prepare("SELECT id FROM users WHERE email='directory-accountant@example.test'").get().id;
  grantCompanyRole(db,accountantId,'role-accountant','company-1');
  const unrelated=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'unrelated-customer@example.test',displayName:'Unrelated Customer',password:'secure-password-123',
  })});
  const unrelatedId=db.prepare("SELECT id FROM users WHERE email='unrelated-customer@example.test'").get().id;
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE user_id=?').get(unrelatedId).n,0);
  const stored=ensureCompanyCustomer(db,unrelatedId,'company-1');
  const directory=await request('/companies/company-1/customers?q=unrelated-customer@example.test',{
    headers:{authorization:`Bearer ${accountant.body.accessToken}`},
  });
  assert.equal(directory.response.status,200,JSON.stringify(directory.body));
  assert.equal(directory.body.some((row)=>row.email==='unrelated-customer@example.test'),false);
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE id=?').get(stored.id).n,1);
  grantCompanyRole(db,unrelatedId,'role-customer','company-1');
  assert.equal(db.prepare('SELECT count(*) AS n FROM customers WHERE user_id=? AND company_id=?').get(unrelatedId,'company-2').n,0);
  const linkedDirectory=await request('/companies/company-1/customers?q=unrelated-customer@example.test',{
    headers:{authorization:`Bearer ${accountant.body.accessToken}`},
  });
  assert.equal(linkedDirectory.body.some((row)=>row.email==='unrelated-customer@example.test'),true);
});
