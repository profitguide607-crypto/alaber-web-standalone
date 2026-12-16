import { chmodSync, lstatSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { encryptBackup } from './backup-crypto.mjs';
import { ensurePrivateDirectory } from './private-directory.mjs';
import { createSqliteSnapshot } from './sqlite-snapshot.mjs';

process.umask(0o077);

const source = resolve(process.env.SQLITE_DATABASE_PATH ?? './data/alaber.sqlite');
const outputDir = ensurePrivateDirectory(process.env.BACKUP_OUTPUT_DIR ?? './backups');
const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS ?? 30);
const keyFile = process.env.BACKUP_ENCRYPTION_KEY_FILE?.trim() || '';
if (!keyFile && !['development', 'test'].includes(process.env.NODE_ENV)) {
  throw new Error('BACKUP_ENCRYPTION_KEY_FILE is required outside explicit development/test mode');
}
if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw new Error('BACKUP_RETENTION_DAYS must be 1..3650');
if (keyFile && !/\.(key|secret)$/.test(keyFile)) throw new Error('Encryption key file must use a .key or .secret suffix');

const stamp = new Date().toISOString().replaceAll(':', '-');
const plain = join(outputDir, `alaber-${stamp}-${randomUUID()}.sqlite`);
createSqliteSnapshot(source, plain);

let artifact = plain;
if (keyFile) {
  const encrypted = `${plain}.enc`;
  try {
    await encryptBackup(plain, encrypted, resolve(keyFile));
    chmodSync(encrypted, 0o600);
    artifact = encrypted;
  } catch (error) {
    rmSync(encrypted, { force: true });
    throw error;
  } finally {
    rmSync(plain, { force: true });
  }
} else chmodSync(plain, 0o600);

const cutoff = Date.now() - retentionDays * 86400000;
for (const name of readdirSync(outputDir)) {
  const path = join(outputDir, name);
  if (!/^alaber-.*\.(sqlite|sqlite\.enc)$/.test(name) || path === artifact) continue;
  let metadata;
  try { metadata = lstatSync(path); }
  catch (error) { if (error.code === 'ENOENT') continue; throw error; }
  if (!metadata.isFile() || metadata.isSymbolicLink() ||
      (typeof process.getuid === 'function' && metadata.uid !== process.getuid())) continue;
  if (metadata.mtimeMs < cutoff) rmSync(path, { force: true });
}
console.log(JSON.stringify({ artifact, encrypted: Boolean(keyFile), retentionDays }));
