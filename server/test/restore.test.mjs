import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseService, MIGRATIONS } from '../dist/database.service.js';

function createDatabase(path, companyName = 'Restore Test Company') {
  const service = new DatabaseService(path);
  service.database.prepare('UPDATE companies SET name_en=? WHERE id=?').run(companyName, 'company-1');
  service.onModuleDestroy();
}

function createBackup(source, backup) {
  execFileSync(
    'node',
    ['scripts/backup-sqlite.mjs', source, backup, '--allow-plaintext-local'],
    { stdio: 'pipe', env: { ...process.env, NODE_ENV: 'test' } },
  );
}

function createEncryptedBackup(source, outputDirectory, keyFile) {
  const output = execFileSync('node', ['scripts/backup-retain.mjs'], {
    encoding: 'utf8',
    env: {
      ...process.env,
      SQLITE_DATABASE_PATH: source,
      BACKUP_OUTPUT_DIR: outputDirectory,
      BACKUP_ENCRYPTION_KEY_FILE: keyFile,
      BACKUP_RETENTION_DAYS: '30',
    },
  });
  return JSON.parse(output.trim().split('\n').at(-1)).artifact;
}

function restore(backup, destination, keyFile, allowLegacy = false) {
  const args = ['scripts/restore-sqlite.mjs', backup, destination];
  if (keyFile) args.push(keyFile);
  if (allowLegacy) args.push('--allow-legacy-cbc');
  return execFileSync('node', args, { encoding: 'utf8', stdio: 'pipe' });
}

function assertNoRestoreStaging(directory) {
  assert.equal(readdirSync(directory).some((name) => name.startsWith('.alaber-restore-')), false);
}

test('restores a verified plaintext backup atomically to a new private database file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-restore-plain-'));
  const source = join(directory, 'source.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const destination = join(directory, 'restored', 'database.sqlite');
  try {
    createDatabase(source, 'Persistent Restore Marker');
    createBackup(source, backup);
    const result = JSON.parse(restore(backup, destination).trim().split('\n').at(-1));
    assert.equal(result.encrypted, false);
    assert.equal(result.mode, '0600');
    assert.equal(result.migrations, MIGRATIONS.length);
    assert.equal(result.foreignKeys, 0);
    assert.equal(statSync(destination).mode & 0o777, 0o600);
    assert.equal(statSync(join(directory, 'restored')).mode & 0o777, 0o700);

    const service = new DatabaseService(destination);
    assert.equal(service.health(), true);
    assert.equal(service.database.prepare('SELECT name_en FROM companies WHERE id=?').get('company-1').name_en,
      'Persistent Restore Marker');
    service.onModuleDestroy();
    assertNoRestoreStaging(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('decrypts an encrypted backup, validates it, and restores without exposing the key', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-restore-encrypted-'));
  const source = join(directory, 'source.sqlite');
  const keyFile = join(directory, 'backup.secret');
  const destination = join(directory, 'restored.sqlite');
  try {
    createDatabase(source, 'Encrypted Restore Marker');
    writeFileSync(keyFile, 'temporary-passphrase-for-test-only');
    chmodSync(keyFile, 0o600);
    const encrypted = createEncryptedBackup(source, join(directory, 'backups'), keyFile);

    const output = restore(encrypted, destination, keyFile);
    const result = JSON.parse(output.trim().split('\n').at(-1));
    assert.equal(result.encrypted, true);
    assert.equal(result.legacyFormat, false);
    assert.equal(result.migrations, MIGRATIONS.length);
    assert.equal(output.includes('temporary-passphrase'), false);
    const restored = new DatabaseSync(destination, { readOnly: true });
    assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(restored.prepare('SELECT name_en FROM companies WHERE id=?').get('company-1').name_en,
      'Encrypted Restore Marker');
    restored.close();
    assertNoRestoreStaging(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('requires explicit opt-in for pre-existing unauthenticated AES-CBC backups', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-restore-legacy-'));
  const source = join(directory, 'source.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const encrypted = `${backup}.enc`;
  const keyFile = join(directory, 'backup.secret');
  const destination = join(directory, 'restored.sqlite');
  try {
    createDatabase(source, 'Legacy Restore Marker');
    createBackup(source, backup);
    writeFileSync(keyFile, 'legacy-passphrase');
    chmodSync(keyFile, 0o600);
    execFileSync('openssl', [
      'enc', '-aes-256-cbc', '-pbkdf2', '-salt', '-in', backup, '-out', encrypted,
      '-pass', `file:${keyFile}`,
    ], { stdio: 'pipe' });

    assert.throws(() => restore(encrypted, destination, keyFile));
    assert.equal(existsSync(destination), false);
    assertNoRestoreStaging(directory);
    const result = JSON.parse(restore(encrypted, destination, keyFile, true).trim().split('\n').at(-1));
    assert.equal(result.legacyFormat, true);
    assert.equal(result.migrations, MIGRATIONS.length);
    const database = new DatabaseSync(destination, { readOnly: true });
    assert.equal(database.prepare('SELECT name_en FROM companies WHERE id=?').get('company-1').name_en,
      'Legacy Restore Marker');
    database.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses invalid backups, wrong keys, unsafe permissions, and existing destinations without residue', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-restore-refusal-'));
  const source = join(directory, 'source.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const keyFile = join(directory, 'backup.key');
  const wrongKey = join(directory, 'wrong.secret');
  const invalid = join(directory, 'invalid.sqlite');
  const destination = join(directory, 'destination.sqlite');
  try {
    createDatabase(source);
    createBackup(source, backup);
    writeFileSync(keyFile, 'right-passphrase');
    writeFileSync(wrongKey, 'wrong-passphrase');
    chmodSync(keyFile, 0o600);
    chmodSync(wrongKey, 0o600);
    const encrypted = createEncryptedBackup(source, join(directory, 'backups'), keyFile);

    assert.throws(() => restore(encrypted, destination, wrongKey));
    assert.equal(existsSync(destination), false);
    assertNoRestoreStaging(directory);

    const tampered = join(directory, 'tampered.sqlite.enc');
    const bytes = readFileSync(encrypted);
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    writeFileSync(tampered, bytes);
    assert.throws(() => restore(tampered, destination, keyFile));
    assert.equal(existsSync(destination), false);
    assertNoRestoreStaging(directory);

    writeFileSync(invalid, 'not a SQLite database');
    assert.throws(() => restore(invalid, destination));
    assert.equal(existsSync(destination), false);
    assertNoRestoreStaging(directory);

    writeFileSync(destination, 'preserve existing target');
    assert.throws(() => restore(backup, destination));
    assert.equal(readFileSync(destination, 'utf8'), 'preserve existing target');
    assert.throws(() => restore(backup, backup));

    const publicDirectory = join(directory, 'public-recovery');
    mkdirSync(publicDirectory, { mode: 0o755 });
    chmodSync(publicDirectory, 0o755);
    const publicDestination = join(publicDirectory, 'restored.sqlite');
    assert.throws(() => restore(backup, publicDestination));
    assert.equal(existsSync(publicDestination), false);
    assertNoRestoreStaging(directory);

    const linkedDirectory = join(directory, 'linked-recovery');
    symlinkSync(directory, linkedDirectory, 'dir');
    const linkedDestination = join(linkedDirectory, 'must-not-create', 'restored.sqlite');
    assert.throws(() => restore(backup, linkedDestination));
    assert.equal(existsSync(join(directory, 'must-not-create')), false);

    const sharedParent = join(directory, 'shared-parent');
    mkdirSync(sharedParent, { mode: 0o777 });
    chmodSync(sharedParent, 0o777);
    const nestedRecovery = join(sharedParent, 'private-recovery');
    assert.throws(() => restore(backup, join(nestedRecovery, 'restored.sqlite')));
    assert.equal(existsSync(nestedRecovery), false);

    const unsafeKey = join(directory, 'unsafe.key');
    writeFileSync(unsafeKey, 'unsafe-passphrase');
    chmodSync(unsafeKey, 0o644);
    assert.throws(() => restore(encrypted, join(directory, 'unsafe-destination.sqlite'), unsafeKey));
    assertNoRestoreStaging(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('refuses destination paths with SQLite sidecars', () => {
  const directory = mkdtempSync(join(tmpdir(), 'alaber-restore-sidecar-'));
  const source = join(directory, 'source.sqlite');
  const backup = join(directory, 'backup.sqlite');
  const destination = join(directory, 'target.sqlite');
  try {
    createDatabase(source);
    createBackup(source, backup);
    writeFileSync(`${destination}-wal`, 'stale sidecar');
    assert.throws(() => restore(backup, destination));
    assert.equal(existsSync(destination), false);
    assertNoRestoreStaging(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
