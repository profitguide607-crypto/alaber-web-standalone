import {
  chmodSync,
  closeSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  linkSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ensurePrivateDirectory } from './private-directory.mjs';

process.umask(0o077);

function pathExists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function validateDatabase(database) {
  const integrity = database.prepare('PRAGMA integrity_check').get().integrity_check;
  const foreignKeys = database.prepare('PRAGMA foreign_key_check').all();
  if (integrity !== 'ok' || foreignKeys.length) {
    throw new Error(`Database failed checks: integrity=${integrity}, foreignKeys=${foreignKeys.length}`);
  }
  return { integrity, foreignKeys: foreignKeys.length };
}

export function createSqliteSnapshot(sourceInput, destinationInput) {
  const source = resolve(sourceInput);
  const destination = resolve(destinationInput);
  if (source === destination) throw new Error('Backup destination must differ from the source database');
  if (pathExists(destination)) throw new Error('Backup destination already exists; refusing to overwrite it');
  const sourceStat = lstatSync(source, { bigint: true });
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || realpathSync(source) !== source) {
    throw new Error('Backup source must be a regular file on a path without symlink components');
  }
  const destinationDirectory = ensurePrivateDirectory(dirname(destination));
  const stagingDirectory = mkdtempSync(join(destinationDirectory, '.alaber-backup-'));
  chmodSync(stagingDirectory, 0o700);
  const stagedBackup = join(stagingDirectory, `${basename(destination)}-${randomUUID()}.sqlite`);

  try {
    const sourceDb = new DatabaseSync(source, { readOnly: true });
    let sourceChecks;
    try {
      sourceChecks = validateDatabase(sourceDb);
      sourceDb.prepare('VACUUM INTO ?').run(stagedBackup);
    } finally { sourceDb.close(); }

    const backupDb = new DatabaseSync(stagedBackup, { readOnly: true });
    let backupChecks;
    try { backupChecks = validateDatabase(backupDb); }
    finally { backupDb.close(); }

    chmodSync(stagedBackup, 0o600);
    const fd = openSync(stagedBackup, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    // Publish only a fully checked snapshot; linkSync fails if the target appeared concurrently.
    linkSync(stagedBackup, destination);
    unlinkSync(stagedBackup);
    try {
      const directoryFd = openSync(destinationDirectory, 'r');
      try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
    } catch { /* Directory fsync is not supported on every filesystem. */ }
    return { source, destination, ...backupChecks, sourceChecks };
  } finally {
    rmSync(stagingDirectory, { recursive: true, force: true });
  }
}
