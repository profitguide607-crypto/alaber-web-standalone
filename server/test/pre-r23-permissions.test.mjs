import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { identityMigration } from '../dist/migrations/001_identity.js';
import { assistantScreenPermissionsMigration } from '../dist/migrations/073_assistant_screen_permissions.js';
import { assistantAssignableRolesMigration } from '../dist/migrations/074_assistant_assignable_roles.js';
import { MessagingService } from '../dist/messaging/messaging.service.js';

test('new permission migration is idempotent and does not grant customer privileges silently', () => {
 const db=new DatabaseSync(':memory:');
 try { db.exec(identityMigration); db.exec(assistantScreenPermissionsMigration); db.exec(assistantScreenPermissionsMigration);
  assert.equal(db.prepare("SELECT count(*) n FROM permissions WHERE code IN ('screen:chat','screen:assistant')").get().n,2);
  assert.equal(db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.code='admin' AND p.code IN ('screen:chat','screen:assistant')").get().n,2);
  assert.equal(db.prepare("SELECT count(*) n FROM role_permissions rp JOIN roles r ON r.id=rp.role_id JOIN permissions p ON p.id=rp.permission_id WHERE r.code='customer' AND p.code IN ('screen:chat','screen:assistant')").get().n,0);
 } finally { db.close(); }
});
test('server denies direct messaging calls without chat permission and cross company', () => {
 process.env.NATIVE_MESSAGING_ENABLED='true';
 const store={database:{prepare(){return {get(){return {ok:1};}};}}};
 let permissions=['catalog:read'];
 const auth={profile(){return {companyRoles:[{companyId:'a',permissions}]};}};
 const messaging=new MessagingService(store,auth);
 assert.throws(()=>messaging.scope('u','a'));
 permissions=['catalog:read','screen:chat'];
 assert.deepEqual(messaging.scope('u','a').permissions,permissions);
 assert.throws(()=>messaging.scope('u','b'));
});

test('assignable access roles contain no financial or administrative permissions', () => {
 const db=new DatabaseSync(':memory:');
 try { db.exec(identityMigration); db.exec(assistantScreenPermissionsMigration); db.exec(assistantAssignableRolesMigration);
  db.exec(assistantAssignableRolesMigration);
  const rows=db.prepare("SELECT r.code,p.code AS permission FROM roles r JOIN role_permissions rp ON rp.role_id=r.id JOIN permissions p ON p.id=rp.permission_id WHERE r.code IN ('assistant_user','chat_user') ORDER BY r.code").all();
  assert.deepEqual(rows.map(r=>[r.code,r.permission]), [['assistant_user','screen:assistant'],['chat_user','screen:chat']]);
 } finally { db.close(); }
});
