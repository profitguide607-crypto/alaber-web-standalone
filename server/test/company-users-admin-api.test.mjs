import assert from 'node:assert/strict';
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
const db = app.get(DatabaseService).database;
after(async () => app.close());

async function request(path, options = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const raw = await response.text();
  return { response, body: raw ? JSON.parse(raw) : null };
}

async function register(email, displayName = email) {
  const result = await request('/auth/register', { method: 'POST', body: JSON.stringify({ email, displayName, password: 'secure-password-123' }) });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const userId = db.prepare('SELECT id FROM users WHERE lower(email)=lower(?)').get(email).id;
  return { id: userId, headers: { authorization: `Bearer ${result.body.accessToken}` } };
}

function createRole(code, permissionCodes) {
  const roleId = `test-role-${code}`;
  db.prepare('INSERT INTO roles(id,code,name,is_system) VALUES(?,?,?,0)').run(roleId, code, code);
  for (const permissionCode of permissionCodes) {
    const permission = db.prepare('SELECT id FROM permissions WHERE code=?').get(permissionCode);
    assert.ok(permission, `missing permission ${permissionCode}`);
    db.prepare('INSERT INTO role_permissions(role_id,permission_id) VALUES(?,?)').run(roleId, permission.id);
  }
  return roleId;
}

function grantRole(userId, companyId, roleId) {
  db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?) ON CONFLICT DO NOTHING').run(userId, companyId);
  db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(userId, companyId, roleId);
}

function audit(action, targetId) {
  return db.prepare('SELECT actor_user_id,entity_type,entity_id,metadata_json FROM audit_log WHERE action=? AND entity_id=? ORDER BY rowid DESC LIMIT 1').get(action, targetId);
}

function metadata(row) { return JSON.parse(row.metadata_json); }

const admin = await register('company-users-admin@example.test', 'Company Users Admin');
db.prepare("INSERT INTO user_company_access(user_id,company_id) VALUES(?,'company-1') ON CONFLICT DO NOTHING").run(admin.id);
db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,'company-1','role-admin') ON CONFLICT DO NOTHING").run(admin.id);
db.prepare("INSERT INTO user_company_access(user_id,company_id) VALUES(?,'company-2') ON CONFLICT DO NOTHING").run(admin.id);
db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,'company-2','role-admin') ON CONFLICT DO NOTHING").run(admin.id);

const companyManagerOnlyRole = createRole('companies-manage-only', ['companies:manage']);
const userManagerOnlyRole = createRole('users-manage-only', ['users:manage']);

// Cover email normalization, active-only lookup, atomic initial customer membership, and idempotence.
test('membership-by-email trims and matches case-insensitively; adds customer once and audits refusals without email', async () => {
  const target = await register('membership-trim@example.test', 'Membership Trim');
  const first = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: '  Membership-Trim@Example.Test  ' }) });
  assert.equal(first.response.status, 201, JSON.stringify(first.body));
  assert.deepEqual(first.body, { userId: target.id, companyId: 'company-1', status: 'granted' });
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-1'").get(target.id).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-customer'").get(target.id).n, 1);
  const membershipAudit = audit('company.membership_granted', target.id);
  assert.equal(membershipAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(membershipAudit), { companyId: 'company-1', targetUserId: target.id, roleCode: 'customer', result: 'granted' });
  const initialRoleAudit = audit('identity.role_granted', target.id);
  assert.equal(initialRoleAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(initialRoleAudit), { companyId: 'company-1', targetUserId: target.id, roleCode: 'customer', result: 'granted' });

  const rowsBefore = db.prepare("SELECT (SELECT count(*) FROM user_company_access WHERE user_id=? AND company_id='company-1') AS access_count, (SELECT count(*) FROM user_company_roles WHERE user_id=? AND company_id='company-1') AS role_count").get(target.id, target.id);
  const duplicate = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: ' MEMBERSHIP-TRIM@EXAMPLE.TEST ' }) });
  assert.equal(duplicate.response.status, 201, JSON.stringify(duplicate.body));
  assert.equal(duplicate.body.status, 'already_member');
  assert.equal(audit('company.membership_granted', target.id).actor_user_id, admin.id);
  assert.equal(metadata(audit('company.membership_granted', target.id)).result, 'already_member');
  const rowsAfter = db.prepare("SELECT (SELECT count(*) FROM user_company_access WHERE user_id=? AND company_id='company-1') AS access_count, (SELECT count(*) FROM user_company_roles WHERE user_id=? AND company_id='company-1') AS role_count").get(target.id, target.id);
  assert.deepEqual(rowsAfter, rowsBefore);

  const unknown = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: 'missing-membership@example.test' }) });
  assert.equal(unknown.response.status, 404);
  const unknownAudit = audit('company.membership_grant_denied', 'company-1');
  assert.equal(unknownAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(unknownAudit), { companyId: 'company-1', targetUserId: '', result: 'active_user_not_found', roleCode: 'customer' });
  assert.equal(unknownAudit.metadata_json.includes('missing-membership@example.test'), false);

  const inactive = await register('membership-inactive@example.test');
  db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(inactive.id);
  const inactiveResult = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: 'membership-inactive@example.test' }) });
  assert.equal(inactiveResult.response.status, 404);
  const inactiveAudit = audit('company.membership_grant_denied', 'company-1');
  assert.equal(metadata(inactiveAudit).result, 'active_user_not_found');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-1'").get(inactive.id).n, 0);

  const invalid = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: 'not-an-email' }) });
  assert.equal(invalid.response.status, 400);
});

test('every mutation requires both permissions in the requested company; GET users remains companies:manage-only', async () => {
  const companiesOnly = await register('companies-only@example.test');
  grantRole(companiesOnly.id, 'company-1', companyManagerOnlyRole);
  const usersOnly = await register('users-only@example.test');
  grantRole(usersOnly.id, 'company-1', userManagerOnlyRole);
  const elsewhereOnly = await register('elsewhere-only@example.test');
  grantRole(elsewhereOnly.id, 'company-2', 'role-admin');
  const target = await register('permission-target@example.test');
  grantRole(target.id, 'company-1', 'role-accountant');
  const body = JSON.stringify({ email: 'permission-target@example.test' });

  assert.equal((await request('/companies/company-1/users', { headers: companiesOnly.headers })).response.status, 200);
  assert.equal((await request('/companies/company-1/users', { headers: usersOnly.headers })).response.status, 403);
  for (const actor of [companiesOnly, usersOnly, elsewhereOnly]) {
    const denied = await request('/companies/company-1/memberships', { method: 'POST', headers: actor.headers, body });
    assert.equal(denied.response.status, 403, JSON.stringify(denied.body));
    const assigned = await request(`/companies/company-1/users/${target.id}/roles`, { method: 'POST', headers: actor.headers,
      body: JSON.stringify({ roleCode: 'inventory_manager' }) });
    assert.equal(assigned.response.status, 403, JSON.stringify(assigned.body));
    const removed = await request(`/companies/company-1/users/${target.id}/roles/accountant`, { method: 'DELETE', headers: actor.headers,
      body: JSON.stringify({}) });
    assert.equal(removed.response.status, 403, JSON.stringify(removed.body));
    const revoked = await request(`/companies/company-1/access/${target.id}/revoke`, { method: 'POST', headers: actor.headers,
      body: JSON.stringify({}) });
    assert.equal(revoked.response.status, 403, JSON.stringify(revoked.body));
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-1'").get(target.id).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-accountant'").get(target.id).n, 1);
  const deniedAudit = audit('company.membership_grant_denied', 'company-1');
  assert.equal(metadata(deniedAudit).result, 'actor_not_authorized');
  assert.equal(metadata(deniedAudit).companyId, 'company-1');
  assert.equal(metadata(audit('identity.role_grant_denied', target.id)).result, 'actor_not_authorized');
  assert.equal(metadata(audit('identity.role_revoke_denied', target.id)).result, 'actor_not_authorized');
  assert.equal(metadata(audit('company.access_revoke_denied', target.id)).result, 'actor_not_authorized');
});

test('allow-listed role assignment is idempotent; forbidden roles, inactive/cross-company targets, and removals are audited', async () => {
  const target = await register('role-admin-target@example.test', 'Role Admin Target');
  const member = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: 'role-admin-target@example.test' }) });
  assert.equal(member.response.status, 201);
  const allowed = ['customer', 'catalog_manager', 'order_manager', 'accountant', 'inventory_manager', 'credit_manager'];
  for (const roleCode of allowed) {
    const response = await request(`/companies/company-1/users/${target.id}/roles`, { method: 'POST', headers: admin.headers,
      body: JSON.stringify({ roleCode }) });
    assert.equal(response.response.status, 201, `${roleCode}: ${JSON.stringify(response.body)}`);
    assert.ok(['granted', 'already_granted'].includes(response.body.status));
    const repeat = await request(`/companies/company-1/users/${target.id}/roles`, { method: 'POST', headers: admin.headers,
      body: JSON.stringify({ roleCode }) });
    assert.equal(repeat.response.status, 201);
    assert.equal(repeat.body.status, 'already_granted');
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1'").get(target.id).n, allowed.length);
  const roleAudit = audit('identity.role_granted', target.id);
  assert.equal(roleAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(roleAudit), { companyId: 'company-1', targetUserId: target.id, roleCode: 'credit_manager', result: 'already_granted' });

  // Existing admin grants are explicitly non-assignable and non-removable through this API.
  db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,'company-1','role-admin')").run(target.id);
  for (const [method, path, body] of [
    ['POST', `/companies/company-1/users/${target.id}/roles`, { roleCode: 'admin' }],
    ['DELETE', `/companies/company-1/users/${target.id}/roles/admin`, {}],
  ]) {
    const response = await request(path, { method, headers: admin.headers, body: JSON.stringify(body) });
    assert.equal(response.response.status, 400, JSON.stringify(response.body));
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-admin'").get(target.id).n, 1);
  assert.equal(metadata(audit('identity.role_grant_denied', target.id)).result, 'role_not_assignable');
  assert.equal(metadata(audit('identity.role_revoke_denied', target.id)).result, 'role_not_assignable');

  const remove = await request(`/companies/company-1/users/${target.id}/roles/inventory_manager`, {
    method: 'DELETE', headers: admin.headers, body: JSON.stringify({}),
  });
  assert.equal(remove.response.status, 200, JSON.stringify(remove.body));
  assert.equal(remove.body.status, 'revoked');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-inventory-manager'").get(target.id).n, 0);
  const removalAudit = audit('identity.role_revoked', target.id);
  assert.equal(removalAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(removalAudit), { companyId: 'company-1', targetUserId: target.id, roleCode: 'inventory_manager', result: 'revoked' });

  const unassigned = await register('role-unassigned-target@example.test');
  const nonMemberRemove = await request(`/companies/company-1/users/${unassigned.id}/roles/accountant`, {
    method: 'DELETE', headers: admin.headers, body: JSON.stringify({}),
  });
  assert.equal(nonMemberRemove.response.status, 404);
  assert.equal(metadata(audit('identity.role_revoke_denied', unassigned.id)).result, 'active_member_not_found');
  const unassignedMember = await request('/companies/company-1/memberships', { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ email: 'role-unassigned-target@example.test' }) });
  assert.equal(unassignedMember.response.status, 201);
  const notAssigned = await request(`/companies/company-1/users/${unassigned.id}/roles/accountant`, {
    method: 'DELETE', headers: admin.headers, body: JSON.stringify({}),
  });
  assert.equal(notAssigned.response.status, 404);
  assert.equal(metadata(audit('identity.role_revoke_denied', unassigned.id)).result, 'role_not_assigned');

  db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(target.id);
  const inactiveTarget = await request(`/companies/company-1/users/${target.id}/roles`, { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ roleCode: 'accountant' }) });
  assert.equal(inactiveTarget.response.status, 404);
  assert.equal(metadata(audit('identity.role_grant_denied', target.id)).result, 'active_member_not_found');
  db.prepare("UPDATE users SET status='active' WHERE id=?").run(target.id);

  const otherCompany = await request(`/companies/company-2/users/${target.id}/roles`, { method: 'POST', headers: admin.headers,
    body: JSON.stringify({ roleCode: 'accountant' }) });
  assert.equal(otherCompany.response.status, 404);
  assert.equal(metadata(audit('identity.role_grant_denied', target.id)).result, 'active_member_not_found');
  const otherCompanyRemove = await request(`/companies/company-2/users/${target.id}/roles/accountant`, {
    method: 'DELETE', headers: admin.headers, body: JSON.stringify({}),
  });
  assert.equal(otherCompanyRemove.response.status, 404);
  assert.equal(metadata(audit('identity.role_revoke_denied', target.id)).result, 'active_member_not_found');
});

test('legacy grant/revoke routes use the same two-permission service; suspended ordinary member revoke cascades roles', async () => {
  const target = await register('legacy-access-target@example.test');
  const granted = await request(`/companies/company-1/access/${target.id}`, { method: 'POST', headers: admin.headers, body: JSON.stringify({}) });
  assert.equal(granted.response.status, 201, JSON.stringify(granted.body));
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1' AND role_id='role-customer'").get(target.id).n, 1);
  db.prepare("INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,'company-1','role-accountant')").run(target.id);
  db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(target.id);
  const revoked = await request(`/companies/company-1/access/${target.id}/revoke`, { method: 'POST', headers: admin.headers, body: JSON.stringify({}) });
  assert.equal(revoked.response.status, 201, JSON.stringify(revoked.body));
  assert.equal(revoked.body.status, 'revoked');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-1'").get(target.id).n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-1'").get(target.id).n, 0);
  const revokedAudit = audit('company.access_revoked', target.id);
  assert.equal(revokedAudit.actor_user_id, admin.id);
  assert.deepEqual(metadata(revokedAudit), { companyId: 'company-1', targetUserId: target.id, result: 'revoked', roles: ['accountant', 'customer'] });

  const companyOnly = await register('legacy-revoke-company-only@example.test');
  grantRole(companyOnly.id, 'company-1', companyManagerOnlyRole);
  const other = await register('legacy-revoke-target@example.test');
  const denied = await request(`/companies/company-1/access/${other.id}/revoke`, { method: 'POST', headers: companyOnly.headers, body: JSON.stringify({}) });
  assert.equal(denied.response.status, 403);
  assert.equal(metadata(audit('company.access_revoke_denied', other.id)).result, 'actor_not_authorized');
});

test('last effective active manager is protected by an immediate transaction; suspended managers do not substitute', async () => {
  db.prepare("INSERT INTO companies(id,code,name_ar,name_en) VALUES('company-users-admin-isolated','TEST-USERS-ADMIN','اختبار','Test')").run();
  const effectiveManagerRole = createRole('effective-combined-manager', ['companies:manage', 'users:manage']);
  const actor = await register('isolated-manager-actor@example.test');
  const second = await register('isolated-manager-second@example.test');
  const suspended = await register('isolated-manager-suspended@example.test');
  grantRole(actor.id, 'company-users-admin-isolated', effectiveManagerRole);
  grantRole(suspended.id, 'company-users-admin-isolated', effectiveManagerRole);
  db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(suspended.id);

  const selfOnly = await request(`/companies/company-users-admin-isolated/access/${actor.id}/revoke`, {
    method: 'POST', headers: actor.headers, body: JSON.stringify({}),
  });
  assert.equal(selfOnly.response.status, 409);
  assert.equal(metadata(audit('company.access_revoke_denied', actor.id)).result, 'last_active_admin');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-users-admin-isolated'").get(actor.id).n, 1);

  grantRole(second.id, 'company-users-admin-isolated', effectiveManagerRole);
  const firstRemoval = await request(`/companies/company-users-admin-isolated/access/${second.id}/revoke`, {
    method: 'POST', headers: actor.headers, body: JSON.stringify({}),
  });
  assert.equal(firstRemoval.response.status, 201, JSON.stringify(firstRemoval.body));
  assert.equal(firstRemoval.body.status, 'revoked');
  const secondRemoval = await request(`/companies/company-users-admin-isolated/access/${actor.id}/revoke`, {
    method: 'POST', headers: actor.headers, body: JSON.stringify({}),
  });
  assert.equal(secondRemoval.response.status, 409);
  assert.equal(metadata(audit('company.access_revoke_denied', actor.id)).result, 'last_active_admin');
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_access WHERE user_id=? AND company_id='company-users-admin-isolated'").get(actor.id).n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM user_company_roles WHERE user_id=? AND company_id='company-users-admin-isolated'").get(second.id).n, 0);
});

test('company profile and its audit entry commit together', async () => {
  const profile = () => db.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get('company-1');
  const before = profile();
  const other = db.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get('company-2');
  const update = () => request('/companies/company-1/profile', { method:'PATCH', headers:admin.headers,
    body: JSON.stringify({nameAr:'شركة التحقق',nameEn:'Profile fixture'}) });
  db.exec(`CREATE TEMP TRIGGER reject_profile_audit BEFORE INSERT ON audit_log
    WHEN NEW.action='company.profile_updated' BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END;`);
  try {
    const failed = await update();
    assert.equal(failed.response.status,500);
    assert.deepEqual(profile(),before);
  } finally { db.exec('DROP TRIGGER reject_profile_audit'); }
  assert.equal((await update()).response.status,200);
  assert.equal(profile().name_en,'Profile fixture');
  assert.deepEqual(db.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get('company-2'),other);
  assert.equal(audit('company.profile_updated','company-1').actor_user_id,admin.id);
});
