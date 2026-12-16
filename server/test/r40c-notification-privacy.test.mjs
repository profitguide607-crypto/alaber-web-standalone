import test from 'node:test';
import assert from 'node:assert/strict';
import { NotificationsService } from '../dist/notifications/notifications.service.js';

test('outbox failures retain a stable diagnostic, never raw personal data', () => {
  const canary = 'person@example.invalid';
  const saved = [];
  const database = {prepare(sql) {
    if (sql.startsWith('SELECT')) return {all: () => [{id:'test', permission:null, payload_json:'{}'}]};
    if (sql.includes("status='processing'")) return {run: () => ({changes: 1})};
    return {run: (diagnostic, id) => saved.push({diagnostic, id})};
  }};
  const service = new NotificationsService({database});
  service.create = () => { throw new Error(canary); };
  assert.equal(service.drain(), 1);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].diagnostic.includes(canary), false, 'raw error text must not persist');
  assert.deepEqual(saved, [{diagnostic:'NOTIFICATION_DELIVERY_FAILED', id:'test'}]);
});
