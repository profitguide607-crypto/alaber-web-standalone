import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';

// New bootstrap exercised with the host Node, not Android. Schema and rejection
// only: no sales, identities, stock, payments or other commercial data written.
async function port() {
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const value = socket.address().port; await new Promise(resolve => socket.close(resolve)); return value;
}
async function stop(child) {
  if (child.exitCode != null || child.signalCode != null) return;
  const done = once(child, 'exit'); child.kill('SIGTERM');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 7000);
  try { await done; } finally { clearTimeout(timeout); }
}
function launch(file) {
  return spawn(process.execPath, [resolve('scripts/mobile-host-entry.mjs'), file], {
    env: { PATH: '', BOOTSTRAP_ADMIN_EMAIL: 'must-not-bootstrap@invalid.test',
      AUTH_JWT_SECRET: 'must-not-inherit', SQLITE_DATABASE_PATH: '/must-not-open.sqlite' },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
}

test('mobile bootstrap uses existing AppModule, private binding, quarantine and owned secrets', { timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'alaber-mobile-schema-'));
  const nonce = randomBytes(32).toString('hex'); const listen = await port();
  const config = join(directory, 'launch.json');
  await writeFile(config, JSON.stringify({ schema: 1, launchNonce: nonce, workspaceId: 'a'.repeat(64),
    dataDirectory: directory, port: listen }), { mode: 0o600 });
  const child = launch(config);
  try {
    let health;
    for (let i = 0; i < 100; i++) {
      assert.equal(child.exitCode, null, 'bootstrap unexpectedly exited');
      try { health = await (await fetch(`http://127.0.0.1:${listen}/v1/health`)).json(); break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(health.status, 'ok');
    assert.equal(health.nativeHost.authorityReady, false);
    assert.equal(health.nativeHost.launchProof, createHash('sha256').update(nonce).digest('hex'));
    assert.equal(health.nativeHost.runtime.version, process.version);
    const blocked = await fetch(`http://127.0.0.1:${listen}/v1/sync/wait?deviceId=x&cursor=0`);
    assert.equal(blocked.status, 423);
    const binding = JSON.parse(await readFile(join(directory, 'workspace-binding.json'), 'utf8'));
    assert.equal(binding.authorityAccepted, false); assert.equal(binding.workspaceId, 'a'.repeat(64));
    const secrets = JSON.parse(await readFile(join(directory, 'host-secrets.json'), 'utf8'));
    assert.notEqual(secrets.jwt, 'must-not-inherit'); assert.ok(secrets.jwt.length >= 43);
    await stop(child);
    const changed = { schema: 1, launchNonce: nonce, workspaceId: 'b'.repeat(64), dataDirectory: directory, port: listen };
    await writeFile(config, JSON.stringify(changed), { mode: 0o600 });
    const other = launch(config); const [code] = await once(other, 'exit'); assert.notEqual(code, 0);
    const retained = JSON.parse(await readFile(join(directory, 'workspace-binding.json'), 'utf8'));
    assert.equal(retained.workspaceId, 'a'.repeat(64));
  } finally { await stop(child); await rm(directory, { recursive: true, force: true }); }
});

test('symlinked launch configuration cannot establish a host', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'alaber-mobile-symlink-'));
  const file = join(directory, 'source.json'), link = join(directory, 'link.json');
  try {
    await writeFile(file, JSON.stringify({ schema: 1, launchNonce: 'a'.repeat(64), workspaceId: 'a'.repeat(64),
      dataDirectory: directory, port: await port() }), { mode: 0o600 });
    await symlink(file, link);
    const child = launch(link); const [code] = await once(child, 'exit'); assert.notEqual(code, 0);
    await assert.rejects(readFile(join(directory, 'authority.sqlite')));
  } finally { await rm(directory, { recursive: true, force: true }); }
});
