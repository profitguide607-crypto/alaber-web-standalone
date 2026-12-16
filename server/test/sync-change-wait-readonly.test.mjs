import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncChangeWaiter } from '../dist/sync/sync-change-waiter.js';

// Pure transport/authorization probes. No database, business entity, API write,
// sales, purchases, stock, receipts or accounting entries are generated.
const input = (overrides = {}) => ({ principal: 'account:device', cursor: '12',
  authorize() {}, pull: () => ({ cursor: '12', entities: [] }), stopped: () => false, ...overrides });

test('returns only a hint, never data or an advanced durable cursor', async () => {
  const result = await new SyncChangeWaiter().wait(input({ pull: () => ({
    cursor: '99', entities: [{ privatePayload: 'must never leave pull boundary' }],
  }) }));
  assert.deepEqual(result, { changed: true, cursor: '12' });
  assert.equal(JSON.stringify(result).includes('privatePayload'), false);
});

test('no visible event gives bounded timeout without global cursor leakage', async () => {
  let now = 0, checks = 0;
  const waiter = new SyncChangeWaiter(() => now, async ms => { now += ms; });
  const result = await waiter.wait(input({ authorize() { checks++; } }), 1000, 500);
  assert.deepEqual(result, { changed: false, cursor: '12' });
  assert.equal(now, 1000);
  assert.equal(checks, 4);
});

test('in-flight account/device revocation rejects before another pull', async () => {
  let now = 0, revoked = false, pulls = 0;
  const waiter = new SyncChangeWaiter(() => now, async ms => { now += ms; revoked = true; });
  await assert.rejects(waiter.wait(input({
    authorize() { if (revoked) throw new Error('revoked'); },
    pull() { pulls++; return { cursor: '12', entities: [] }; },
  }), 1000, 500), /revoked/);
  assert.equal(pulls, 1);
  assert.deepEqual(await waiter.wait(input({ pull: () => ({ cursor: '13', entities: [{}] }) })),
    { changed: true, cursor: '12' }); // Capacity released on error.
});

test('disconnect releases the request without reading additional data', async () => {
  let stop = false, pulls = 0, now = 0;
  const waiter = new SyncChangeWaiter(() => now, async ms => { now += ms; stop = true; });
  assert.deepEqual(await waiter.wait(input({ stopped: () => stop,
    pull() { pulls++; return { cursor: '12', entities: [] }; } }), 1000, 500),
  { changed: false, cursor: '12' });
  assert.equal(pulls, 1);
});

test('one principal cannot hold more than two requests; release restores capacity', async () => {
  let resume;
  const hold = new Promise(resolve => { resume = resolve; });
  let closed = false;
  const waiter = new SyncChangeWaiter(Date.now, () => hold);
  const first = waiter.wait(input({ stopped: () => closed }));
  const second = waiter.wait(input({ stopped: () => closed }));
  await assert.rejects(waiter.wait(input()), error => error.getStatus() === 429);
  closed = true; resume();
  await Promise.all([first, second]);
  assert.deepEqual(await waiter.wait(input({ stopped: () => true })), { changed: false, cursor: '12' });
});

test('malformed, negative, fractional and unsafe cursors fail before pull', async () => {
  for (const cursor of ['-1', '01', '1e2', '1.1', 'NaN', '', '9007199254740992', 'x'.repeat(160)]) {
    let calls = 0;
    await assert.rejects(new SyncChangeWaiter().wait(input({ cursor, pull() { calls++; } })),
      error => error.getStatus() === 400);
    assert.equal(calls, 0);
  }
});

test('an event visible after reconnect wakes the same authorized feed', async () => {
  let now = 0, visible = false;
  const waiter = new SyncChangeWaiter(() => now, async ms => { now += ms; visible = true; });
  const result = await waiter.wait(input({ pull: () => ({ cursor: visible ? '13' : '12', entities: visible ? [{}] : [] }) }), 1000, 500);
  assert.deepEqual(result, { changed: true, cursor: '12' });
  assert.equal(now, 500);
});
