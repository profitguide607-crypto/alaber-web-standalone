import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseService, MIGRATIONS, MIGRATION_MANIFEST } from '../dist/database.service.js';

// Policy checks read executable code only; the mandated header comment mentions
// the removed symbol by name, which is documentation, not a mechanism.
const raw = readFileSync(new URL('../src/database.service.ts', import.meta.url), 'utf8');
const source = raw.split('\n').filter(line => !line.trimStart().startsWith('//')).join('\n');

// Round 78 migration policy: one unified sequence, no owner-deferred blocking
// list, and any future migration needs written owner approval beforehand.
test('the manifest exposes no owner-deferred exclusion list', () => {
  assert.equal(/OWNER_DEFERRED_MIGRATIONS/.test(source), false);
  assert.equal(MIGRATION_MANIFEST.length, MIGRATIONS.length);
});

test('the manifest is contiguous from 001 to the last id without gaps', () => {
  const ids = MIGRATION_MANIFEST.map((row) => row.id);
  assert.equal(ids.length, 84);
  ids.forEach((id, index) => {
    assert.match(id, /^\d{3}_[a-z0-9_]+$/);
    assert.equal(id.slice(0, 3), String(index + 1).padStart(3, '0'));
  });
  assert.equal(ids.at(-1), '084_return_refund_link');
});

test('no migration is skipped by a blocking list or an offline-only path', () => {
  assert.equal(/OFFLINE_DEFINITION_MIGRATION/.test(source), false);
  assert.equal(/applyDefinitionReconciliationSchema/.test(source), false);
  assert.equal(/deferredMigrations/.test(source), false);
  assert.equal(/includes\(migration\.id\)[^\n]*\bbreak;/.test(source), false);
});

test('a fresh database boots the whole sequence once, and a second boot reapplies nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alaber-migration-policy-'));
  const file = join(dir, 'boot.sqlite');
  try {
    const first = new DatabaseService(file);
    assert.equal(first.database.prepare('SELECT count(*) n FROM schema_migrations').get().n, 84);
    assert.equal(first.database.prepare('SELECT id FROM schema_migrations ORDER BY rowid DESC LIMIT 1').get().id, '084_return_refund_link');
    assert.equal(first.database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(first.database.prepare('PRAGMA foreign_key_check').all(), []);
    assert.ok(first.database.prepare("SELECT 1 FROM sqlite_master WHERE name='native_definition_reconciliations'").get());
    first.onModuleDestroy();
    const second = new DatabaseService(file);
    assert.equal(second.database.prepare('SELECT count(*) n FROM schema_migrations').get().n, 84);
    assert.equal(second.database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    second.onModuleDestroy();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
