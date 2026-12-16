import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const active = new WeakSet<DatabaseSync>();

/**
 * A synchronous integration seam, not a new business transaction implementation.
 * Existing services keep their BEGIN/COMMIT/ROLLBACK calls; only during this
 * non-yielding scope those calls become nested savepoints on the same SQLite
 * connection. The domain effect, feed and acknowledgement commit together.
 * Never use this for network/async work or a second database connection.
 */
export function atomicSyncCommit<T, R>(
  database: DatabaseSync, apply: () => T, persist: (result: T) => R,
): R {
  if (active.has(database)) throw new Error('sync_atomic_scope_reentrant');
  if (apply.constructor.name === 'AsyncFunction' || persist.constructor.name === 'AsyncFunction') {
    throw new Error('sync_atomic_requires_synchronous_domain');
  }
  const original = database.exec;
  const ownDescriptor = Object.getOwnPropertyDescriptor(database, 'exec');
  const run = (sql: string) => original.call(database, sql);
  const prefix = `sync_${randomBytes(12).toString('hex')}`;
  const stack: string[] = [];
  let sequence = 0;
  // Starting outside the try is deliberate: never roll back somebody else's
  // existing transaction when BEGIN itself fails.
  run('BEGIN IMMEDIATE');
  active.add(database);
  try {
    Object.defineProperty(database, 'exec', { configurable: true, writable: true,
      value: (sql: string) => {
        const command = sql.trim().replace(/;\s*$/, '').trim();
        if (/^BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?$/i.test(command)) {
          const name = `${prefix}_${++sequence}`;
          run(`SAVEPOINT ${name}`); stack.push(name); return;
        }
        if (/^(?:COMMIT|END)(?:\s+TRANSACTION)?$/i.test(command)) {
          const name = stack[stack.length - 1];
          if (!name) throw new Error('sync_domain_commit_without_begin');
          run(`RELEASE SAVEPOINT ${name}`); stack.pop(); return;
        }
        if (/^ROLLBACK(?:\s+TRANSACTION)?$/i.test(command)) {
          const name = stack[stack.length - 1];
          if (!name) throw new Error('sync_domain_rollback_without_begin');
          run(`ROLLBACK TO SAVEPOINT ${name}`); run(`RELEASE SAVEPOINT ${name}`);
          stack.pop(); return;
        }
        // Existing command-local SAVEPOINT/ROLLBACK TO/RELEASE statements pass
        // through. Compound transaction control is never silently interpreted.
        if (/^(?:BEGIN|COMMIT|END)\b/i.test(command) ||
            (/^ROLLBACK\b/i.test(command) && !/^ROLLBACK\s+(?:TRANSACTION\s+)?TO\b/i.test(command))) {
          throw new Error('sync_compound_transaction_control_unsupported');
        }
        if (command.includes(';')) throw new Error('sync_compound_sql_unsupported');
        if (/^(?:SAVEPOINT|RELEASE(?:\s+SAVEPOINT)?|ROLLBACK\s+(?:TRANSACTION\s+)?TO(?:\s+SAVEPOINT)?)\s+[A-Za-z_][A-Za-z0-9_]*$/i.test(command)) {
          return run(sql);
        }
        // Audited services use prepared statements for data. Do not let an
        // opaque/comment-prefixed exec escape the outer transaction boundary.
        throw new Error('sync_exec_statement_unsupported');
      },
    });
    const result = apply();
    rejectThenable(result);
    if (stack.length) throw new Error('sync_domain_transaction_unbalanced');
    const response = persist(result);
    rejectThenable(response);
    if (stack.length) throw new Error('sync_persist_transaction_unbalanced');
    run('COMMIT');
    return response;
  } catch (error) {
    try { run('ROLLBACK'); }
    catch { throw new Error('sync_atomic_rollback_unconfirmed', { cause: error }); }
    throw error;
  } finally {
    if (ownDescriptor) Object.defineProperty(database, 'exec', ownDescriptor);
    else Reflect.deleteProperty(database, 'exec');
    active.delete(database);
  }
}

function rejectThenable(value: unknown): void {
  if (value !== null && (typeof value === 'object' || typeof value === 'function') &&
      typeof (value as { then?: unknown }).then === 'function') {
    throw new Error('sync_atomic_requires_synchronous_domain');
  }
}
