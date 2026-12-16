import { backup, DatabaseSync } from 'node:sqlite';
import { chmodSync, linkSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseService, MIGRATION_MANIFEST, validateMigrationHistory } from '../dist/database.service.js';

// Never upgrade the source or overwrite an existing destination. Run on a
// stopped server's verified backup; the result is a separate review artifact.
const [input, output, ...rest] = process.argv.slice(2);
if (!input || !output || rest.length || resolve(input) === resolve(output)) {
  console.error('Usage: node scripts/upgrade-definition-schema-083.mjs <offline-backup.sqlite> <new-reviewed-copy.sqlite>');
  process.exit(2);
}
let stage, source, service;
try {
  if (!statSync(input).isFile()) throw new Error('source_not_file');
  stage = mkdtempSync(join(dirname(resolve(output)), '.schema-083-'));
  const copy = join(stage, 'review.sqlite');
  source = new DatabaseSync(resolve(input), { readOnly: true });
  await backup(source, copy);
  source.close(); source = undefined;
  chmodSync(copy, 0o600);
  const check = new DatabaseSync(copy, { readOnly: true });
  let before;
  try {
    before = check.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();
    validateMigrationHistory(before);
    if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
        check.prepare('PRAGMA foreign_key_check').all().length) throw new Error('input_integrity');
  } finally { check.close(); }
  service = new DatabaseService(copy);
  // Round 78: 083 belongs to the unified startup sequence, so opening the
  // reviewed copy applies it. No explicit offline migration step remains.
  const after = service.database.prepare('SELECT id,checksum FROM schema_migrations ORDER BY rowid').all();
  validateMigrationHistory(after);
  const types = service.database.prepare("SELECT type,name FROM sqlite_master WHERE name IN ('native_definition_reconcile_chunks','native_definition_reconciliations','idx_native_definition_reconciliations_workspace','native_definition_reconcile_chunk_no_update','native_definition_reconcile_chunk_no_delete','native_definition_reconciliation_no_update','native_definition_reconciliation_no_delete')").all();
  if (after.length !== MIGRATION_MANIFEST.length || types.length !== 7 || !service.health() ||
      service.database.prepare('PRAGMA foreign_key_check').all().length) throw new Error('output_integrity');
  service.database.exec('PRAGMA journal_mode=DELETE');
  service.onModuleDestroy(); service = undefined;
  linkSync(copy, resolve(output));
  console.log(JSON.stringify({before:before.length, after:after.length, source_modified:false, destination_replaced:false, published:false}));
} catch {
  console.error('Schema 083 upgrade rejected; no output was promoted. Check backup history, integrity, schema conflicts and destination availability.');
  process.exitCode = 1;
} finally {
  source?.close();
  service?.onModuleDestroy();
  if (stage) rmSync(stage,{recursive:true,force:true});
}
