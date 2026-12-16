import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  linkSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { decryptBackup } from './backup-crypto.mjs';
import { ensurePrivateDirectory } from './private-directory.mjs';
import { validateMigrationHistory } from '../dist/database.service.js';

process.umask(0o077);

const [inputArg, destinationArg, keyFileArg, ...extra] = process.argv.slice(2);
const allowLegacy = process.env.ALLOW_LEGACY_CBC_RESTORE === '1' || extra.includes('--allow-legacy-cbc');
if (!inputArg || !destinationArg || extra.some((value) => value !== '--allow-legacy-cbc') || extra.length > 1) {
  throw new Error('Usage: node scripts/restore-sqlite.mjs <backup.sqlite[.enc]> <new-database-path> [key-file.key] [--allow-legacy-cbc]');
}

const input = resolve(inputArg);
const destination = resolve(destinationArg);
const keyFile = keyFileArg ? resolve(keyFileArg) : undefined;
const pathExists = (path) => {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};
if (input === destination) throw new Error('Restore source and destination must differ');
if (!existsSync(input) || !lstatSync(input).isFile() || lstatSync(input).isSymbolicLink() || realpathSync(input) !== input) {
  throw new Error('Restore input must be a regular file on a path without symlink components');
}
if (pathExists(destination)) throw new Error('Restore destination already exists; refusing to overwrite it');
if (pathExists(`${destination}-wal`) || pathExists(`${destination}-shm`)) {
  throw new Error('Restore destination has SQLite sidecars; refusing to replace an active or stale database');
}
if (input.endsWith('.enc') !== Boolean(keyFile)) {
  throw new Error('Encrypted .enc backups require a key file; plaintext backups must not receive one');
}
if (process.env.NODE_ENV === 'production' && !keyFile) {
  throw new Error('Encrypted backup and key file are required for production restore');
}
if (allowLegacy && !keyFile) throw new Error('Legacy CBC opt-in only applies to an encrypted .enc backup');
if (keyFile) {
  if (!/\.(key|secret)$/.test(keyFile)) throw new Error('Encryption key file must use a .key or .secret suffix');
  if (!existsSync(keyFile) || !lstatSync(keyFile).isFile() || lstatSync(keyFile).isSymbolicLink() || realpathSync(keyFile) !== keyFile) {
    throw new Error('Encryption key must be a regular file on a path without symlink components');
  }
  if ((statSync(keyFile).mode & 0o077) !== 0) {
    throw new Error('Encryption key permissions must not allow group or other access');
  }
}

function copyToPrivateFile(sourcePath, targetPath, maxBytes = Infinity) {
  const pathStat = lstatSync(sourcePath, { bigint: true });
  if (!pathStat.isFile() || pathStat.isSymbolicLink()) throw new Error('Restore source must be a regular non-symlink file');
  const sourceFd = openSync(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  let targetFd;
  let created = false;
  try {
    const sourceStat = fstatSync(sourceFd, { bigint: true });
    if (!sourceStat.isFile()) throw new Error('Restore input must be a regular file');
    if (sourceStat.dev !== pathStat.dev || sourceStat.ino !== pathStat.ino) throw new Error('Restore source changed while it was being opened');
    if (Number.isFinite(maxBytes) && sourceStat.size > BigInt(maxBytes)) throw new Error('Encryption key file is unexpectedly large');
    if (targetPath.endsWith('.secret') && (sourceStat.mode & 0o077n) !== 0n) {
      throw new Error('Encryption key permissions must not allow group or other access');
    }
    targetFd = openSync(targetPath, 'wx', 0o600);
    created = true;
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesCopied = 0n;
    while (true) {
      const bytesRead = readSync(sourceFd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      bytesCopied += BigInt(bytesRead);
      let offset = 0;
      while (offset < bytesRead) offset += writeSync(targetFd, buffer, offset, bytesRead - offset);
    }
    const afterStat = fstatSync(sourceFd, { bigint: true });
    if (bytesCopied !== sourceStat.size || afterStat.dev !== sourceStat.dev || afterStat.ino !== sourceStat.ino ||
        afterStat.size !== sourceStat.size || afterStat.mtimeNs !== sourceStat.mtimeNs || afterStat.ctimeNs !== sourceStat.ctimeNs) {
      throw new Error('Restore source changed while it was being copied');
    }
    fsyncSync(targetFd);
    closeSync(targetFd);
    targetFd = undefined;
  } catch (error) {
    if (targetFd !== undefined) closeSync(targetFd);
    if (created) rmSync(targetPath, { force: true });
    throw error;
  } finally {
    closeSync(sourceFd);
  }
}

function validateDatabase(path) {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = database.prepare('PRAGMA integrity_check').get().integrity_check;
    const foreignKeys = database.prepare('PRAGMA foreign_key_check').all();
    const migrations = database.prepare('SELECT id, checksum FROM schema_migrations ORDER BY id').all();
    if (integrity !== 'ok' || foreignKeys.length !== 0) {
      throw new Error(`Database integrity failed: integrity=${integrity}, foreignKeys=${foreignKeys.length}`);
    }
    // Same explicit <=082 approval boundary as the real bootstrap. Historical
    // 083 receipts are read-compatible; restoring never authorizes running 083.
    validateMigrationHistory(migrations);
    return { migrations: migrations.length, foreignKeys: foreignKeys.length };
  } finally {
    database.close();
  }
}

const destinationDirectory = ensurePrivateDirectory(dirname(destination));
const stageDirectory = mkdtempSync(join(destinationDirectory, '.alaber-restore-'));
chmodSync(stageDirectory, 0o700);
const stagedInput = join(stageDirectory, input.endsWith('.enc') ? 'source.enc' : 'source.sqlite');
const stagedKey = keyFile ? join(stageDirectory, 'restore.secret') : undefined;
const stagedDatabase = join(stageDirectory, basename(destination));

try {
  copyToPrivateFile(input, stagedInput);
  if (keyFile) copyToPrivateFile(keyFile, stagedKey, 4096);
  let legacyFormat = false;
  if (stagedKey) {
    const result = await decryptBackup(stagedInput, stagedDatabase, stagedKey, { allowLegacy });
    legacyFormat = result.legacyFormat;
  } else {
    copyToPrivateFile(stagedInput, stagedDatabase);
  }
  chmodSync(stagedDatabase, 0o600);
  const checks = validateDatabase(stagedDatabase);
  const fd = openSync(stagedDatabase, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
  // A hard link publishes the fully validated file atomically and fails rather than overwriting a raced destination.
  linkSync(stagedDatabase, destination);
  unlinkSync(stagedDatabase);
  try {
    const directoryFd = openSync(destinationDirectory, 'r');
    try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  } catch { /* Directory fsync is not supported on every filesystem. */ }
  if (legacyFormat) console.error('Warning: legacy AES-CBC backup has no authenticated encryption; validate its provenance independently.');
  console.log(JSON.stringify({ destination, ...checks, mode: '0600', encrypted: Boolean(keyFile), legacyFormat }));
} finally {
  rmSync(stageDirectory, { recursive: true, force: true });
}
