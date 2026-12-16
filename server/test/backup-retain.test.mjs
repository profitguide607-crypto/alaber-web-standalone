import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseService, MIGRATIONS } from '../dist/database.service.js';

const outputFiles = (directory) =>
  readdirSync(directory).filter((name) => /^alaber-.*\.(sqlite|sqlite\.enc)$/.test(name));

const runRetentionBackup = (source, directory, keyFile, retentionDays = '30', quiet = false, nodeEnv = 'test') =>
  execFileSync('node', ['scripts/backup-retain.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
    stdio: quiet ? 'ignore' : 'pipe',
    env: {
      ...process.env,
      SQLITE_DATABASE_PATH: source,
      BACKUP_OUTPUT_DIR: directory,
      BACKUP_ENCRYPTION_KEY_FILE: keyFile,
      BACKUP_RETENTION_DAYS: retentionDays,
      NODE_ENV: nodeEnv,
    },
  });

test('encrypted retention backup works in production and prunes expired copies', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-retain-'));
  const source = join(directory, 'source.sqlite');
  const output = join(directory, 'backups');
  const keyFile = join(directory, 'test.key');
  const restored = join(directory, 'restored.sqlite');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    writeFileSync(keyFile, 'temporary-test-only-passphrase');
    chmodSync(keyFile, 0o600);
    mkdirSync(output, { recursive: true, mode: 0o700 });
    chmodSync(output, 0o700);
    const stalePlain = join(output, 'alaber-expired.sqlite');
    const staleEncrypted = join(output, 'alaber-expired.sqlite.enc');
    writeFileSync(stalePlain, 'stale');
    writeFileSync(staleEncrypted, 'stale');
    const old = new Date(Date.now() - 3 * 86400000);
    utimesSync(stalePlain, old, old);
    utimesSync(staleEncrypted, old, old);

    const resultText = runRetentionBackup(source, output, keyFile, '1', false, 'production');
    const result = JSON.parse(resultText.trim().split('\n').at(-1));
    assert.equal(result.encrypted, true);
    assert.equal(result.retentionDays, 1);
    assert.equal(existsSync(stalePlain), false);
    assert.equal(existsSync(staleEncrypted), false);
    assert.equal(statSync(output).mode & 0o077, 0);
    assert.deepEqual(outputFiles(output), [result.artifact.split('/').at(-1)]);
    assert.equal((statSync(result.artifact).mode & 0o777), 0o600);

    execFileSync('node', ['scripts/restore-sqlite.mjs', result.artifact, restored, keyFile], { stdio: 'pipe' });
    const restoredDb = new DatabaseSync(restored, { readOnly: true });
    assert.equal(restoredDb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(restoredDb.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
    assert.equal(restoredDb.prepare('PRAGMA foreign_key_check').all().length, 0);
    restoredDb.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('production retention refuses to create a plaintext backup without an encryption key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-retain-production-'));
  const source = join(directory, 'source.sqlite');
  const output = join(directory, 'backups');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    assert.throws(
      () => runRetentionBackup(source, output, '', '30', true, 'production'),
      /Command failed/,
    );
    assert.equal(existsSync(output), true);
    assert.deepEqual(outputFiles(output), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('failed encryption removes plaintext and partial artifacts', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-retain-failure-'));
  const source = join(directory, 'source.sqlite');
  const output = join(directory, 'backups');
  const missingKey = join(directory, 'missing.secret');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    assert.throws(() => runRetentionBackup(source, output, missingKey, '30', true), /Command failed/);
    assert.deepEqual(outputFiles(output), []);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
