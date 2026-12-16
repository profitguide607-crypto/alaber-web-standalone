import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
test('bootstrap failure emits a stable diagnostic without raw exception text', () => {
  const r = spawnSync(process.execPath, ['dist/bootstrap-admin.js'], {encoding:'utf8', env:{...process.env, BOOTSTRAP_ADMIN_EMAIL:'', NODE_NO_WARNINGS:'1'}});
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr.trim(), 'BOOTSTRAP_ADMIN_EMAIL_REQUIRED');
});
