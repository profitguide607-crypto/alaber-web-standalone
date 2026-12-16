import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseService, MIGRATIONS } from '../dist/database.service.js';

function createLocalPlaintextBackup(source, destination) {
  return execFileSync(
    'node',
    ['scripts/backup-sqlite.mjs', source, destination, '--allow-plaintext-local'],
    { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test' } },
  );
}

test('backs up SQLite and verifies the restored database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-backup-'));
  const source = join(directory, 'source.sqlite');
  const destination = join(directory, 'backup.sqlite');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    const output = createLocalPlaintextBackup(source, destination);
    assert.match(output, /"integrity":"ok"/);
    const backup = new DatabaseSync(destination, { readOnly: true });
    assert.equal(statSync(destination).mode & 0o777, 0o600);
    assert.equal(backup.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(backup.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
    assert.deepEqual(backup.prepare('PRAGMA foreign_key_check').all(), []);
    backup.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('plaintext backup CLI refuses production even when the local opt-in flag is supplied', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-backup-production-'));
  const source = join(directory, 'source.sqlite');
  const destination = join(directory, 'backup.sqlite');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    const result = spawnSync(
      'node',
      ['scripts/backup-sqlite.mjs', source, destination, '--allow-plaintext-local'],
      { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production' } },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Plaintext backup is restricted/);
    assert.equal(existsSync(destination), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses an existing backup destination and preserves its contents', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-backup-no-clobber-'));
  const source = join(directory, 'source.sqlite');
  const destination = join(directory, 'backup.sqlite');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    writeFileSync(destination, 'existing artifact must survive');
    assert.throws(() => createLocalPlaintextBackup(source, destination));
    assert.equal(readFileSync(destination, 'utf8'), 'existing artifact must survive');
    assert.equal(readdirSync(directory).some((name) => name.startsWith('.alaber-backup-')), false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses a public backup destination directory without creating an artifact', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-backup-public-dir-'));
  const source = join(directory, 'source.sqlite');
  const outputDirectory = join(directory, 'public-output');
  const destination = join(outputDirectory, 'backup.sqlite');
  const service = new DatabaseService(source);
  service.onModuleDestroy();
  try {
    mkdirSync(outputDirectory, { mode: 0o755 });
    chmodSync(outputDirectory, 0o755);
    assert.throws(() => createLocalPlaintextBackup(source, destination));
    assert.equal(existsSync(destination), false);
    assert.equal(readdirSync(outputDirectory).length, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
