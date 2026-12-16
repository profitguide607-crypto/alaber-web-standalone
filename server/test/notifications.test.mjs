import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { NotificationsService } from '../dist/notifications/notifications.service.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';

const store = new DatabaseService(':memory:');
const db = store.database;
db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('notify-admin','notify-admin@example.test','hash','Notify Admin','active')").run();
grantCompanyRole(db, 'notify-admin', 'role-admin');
db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('notify-admin','company-1')").run();
const notifications = new NotificationsService(store);
const input = {
  companyId: 'company-1', recipientUserId: 'notify-admin', type: 'test', entityType: 'test_entity', entityId: 'entity-1',
  titleAr: 'تنبيه', titleEn: 'Notice', bodyAr: 'نص التنبيه', bodyEn: 'Notification body', actionPath: '/orders/entity-1', dedupeKey: 'test:entity-1',
};
after(() => store.onModuleDestroy());

test('notification creation is deduplicated and scoped to the recipient company', () => {
  const first = notifications.create(input);
  const second = notifications.create(input);
  assert.equal(first.id, second.id);
  assert.equal(notifications.unreadCount('notify-admin', 'company-1').count, 1);
  assert.equal(notifications.list('notify-admin', 'company-1')[0].status, 'unread');
  assert.deepEqual(notifications.markRead('notify-admin', 'company-1', first.id).status, 'read');
  assert.equal(notifications.unreadCount('notify-admin', 'company-1').count, 0);
  assert.equal(notifications.resolve('notify-admin', 'company-1', first.id).status, 'resolved');
  assert.equal(notifications.list('notify-admin', 'company-other').length, 0);
});

test('permission fan-out targets only active members with the requested permission', () => {
  const created = notifications.createForPermission({ ...input, dedupeKey: 'fanout:entity-2', entityId: 'entity-2' }, 'payments:write');
  assert.equal(created.length, 1);
  assert.equal(created[0].recipient_user_id, 'notify-admin');
});

test('notification outbox drains atomically and remains idempotent', () => {
  notifications.enqueue({ ...input, dedupeKey: 'outbox:entity-3', entityId: 'entity-3' }, 'event:entity-3');
  notifications.enqueue({ ...input, dedupeKey: 'outbox:entity-3', entityId: 'entity-3' }, 'event:entity-3');
  assert.equal(notifications.drain(), 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM notifications WHERE entity_id='entity-3'").get().n, 1);
  assert.equal(db.prepare("SELECT status FROM notification_outbox WHERE event_key='event:entity-3'").get().status, 'processed');
});
