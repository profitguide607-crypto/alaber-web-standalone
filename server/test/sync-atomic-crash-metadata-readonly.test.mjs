import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { atomicSyncCommit } from '../dist/sync/sync-atomic-commit.js';

// Hard-crash probe of an isolated metadata-only SQLite file. This never opens a
// workspace, constructs a business service or creates any commercial records.
const child = process.argv[2] === '--metadata-child';
if (child) {
  const db = new DatabaseSync(process.argv[3]); const point = process.argv[4];
  const crash = at => { if (point === at) process.kill(process.pid, 'SIGKILL'); };
  atomicSyncCommit(db, () => {
    db.exec('BEGIN IMMEDIATE');
    db.prepare('INSERT INTO metadata_effect VALUES(?)').run('probe');
    db.exec('COMMIT'); crash('after-domain-commit'); return 'probe';
  }, result => {
    db.prepare('INSERT INTO metadata_event VALUES(?)').run(result); crash('after-event');
    db.prepare('INSERT INTO metadata_ack VALUES(?)').run(result); crash('after-ack'); return result;
  });
  crash('after-outer-commit'); db.close();
} else {
  for (const point of ['after-domain-commit', 'after-event', 'after-ack', 'after-outer-commit']) {
    test(`real process SIGKILL ${point} retains all metadata or none`, () => {
      const folder = mkdtempSync(join(tmpdir(), 'alaber-sync-metadata-crash-')); const path = join(folder, 'metadata.sqlite');
      try {
        const initial = new DatabaseSync(path);
        initial.exec('CREATE TABLE metadata_effect(id TEXT); CREATE TABLE metadata_event(id TEXT); CREATE TABLE metadata_ack(id TEXT);');
        assert.ok(initial.prepare('PRAGMA synchronous').get().synchronous >= 2); initial.close();
        const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--metadata-child', path, point], { timeout: 10000 });
        assert.equal(result.error, undefined); assert.equal(result.signal, 'SIGKILL', result.stderr?.toString());
        const reopened = new DatabaseSync(path);
        try {
          assert.equal(reopened.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
          const expected = point === 'after-outer-commit' ? 1 : 0;
          for (const table of ['metadata_effect', 'metadata_event', 'metadata_ack']) {
            assert.equal(reopened.prepare(`SELECT count(*) n FROM ${table}`).get().n, expected);
          }
        } finally { reopened.close(); }
      } finally { rmSync(folder, { recursive: true, force: true }); }
    });
  }
}
