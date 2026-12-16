/**
 * R90 / PCM-SEC-01 — operational-data retention.
 *
 * Scope, by contract: ONLY expired operational rows are ever deleted. The
 * financial and audit tables are hard-excluded here AND guarded by an
 * independent assertion, so a future edit that adds one of them fails loudly
 * instead of silently destroying evidence.
 *
 * No migration, no schema change, no trigger: reads and deletes only.
 */
import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database.service';

/** Tables that must never be touched by retention, whatever their age. */
export const PROTECTED_TABLES = Object.freeze([
  'audit_log',
  'sales_invoices',
  'sales_returns',
  'sales_return_lines',
  'customer_refund_requests',
  'customer_refund_events',
  'customer_refund_payout_references',
  'customer_return_requests',
  'customer_return_request_decisions',
  'customer_order_receipts',
  'journal_entries',
  'journal_lines',
] as const);

type Unit = 'iso' | 'epoch_ms';

interface Plan {
  table: string;
  column: string;
  unit: Unit;
  /** Operational lifetime in days, exactly as the signed policy states. */
  days: number;
}

/**
 * Operational rows only. Each entry mirrors a row in RETENTION-POLICY.md §3.
 * `days` is the *operational* window, never the financial one.
 */
export const RETENTION_PLAN: readonly Plan[] = Object.freeze([
  { table: 'guest_sessions', column: 'expires_at', unit: 'iso', days: 30 },
  { table: 'refresh_sessions', column: 'expires_at', unit: 'iso', days: 30 },
  { table: 'device_pairing_tickets', column: 'expires_at', unit: 'iso', days: 30 },
  { table: 'notifications', column: 'expires_at', unit: 'iso', days: 30 },
  { table: 'idempotency_records', column: 'created_at', unit: 'iso', days: 30 },
  { table: 'chat_local_sessions', column: 'expires_at', unit: 'epoch_ms', days: 30 },
  { table: 'chat_local_otp', column: 'expires_at', unit: 'epoch_ms', days: 30 },
]);

export interface PurgeResult {
  dryRun: boolean;
  total: number;
  byTable: Record<string, number>;
  skipped: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Refuses any plan that names a protected table; kept public for testing. */
export function assertPlanIsSafe(plan: readonly Plan[]): void {
  for (const entry of plan) {
    if ((PROTECTED_TABLES as readonly string[]).includes(entry.table)) {
      throw new Error(`RETENTION_PROTECTED_TABLE:${entry.table}`);
    }
    if (!Number.isSafeInteger(entry.days) || entry.days <= 0) {
      throw new Error(`RETENTION_INVALID_WINDOW:${entry.table}`);
    }
  }
}

@Injectable()
export class RetentionService {
  constructor(private readonly store: DatabaseService) {}

  private get db() {
    return this.store.database;
  }

  /** True when the table exists in this schema; a missing table is skipped, not fatal. */
  private exists(table: string): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(table) as { name: string } | undefined;
    return Boolean(row);
  }

  /**
   * Deletes expired operational rows. `dryRun` counts them and deletes nothing.
   * Runs inside one transaction so a partial purge can never be half-applied.
   */
  purgeExpired(dryRun: boolean, nowMs: number = Date.now()): PurgeResult {
    assertPlanIsSafe(RETENTION_PLAN);
    const byTable: Record<string, number> = {};
    const skipped: string[] = [];
    let total = 0;

    // node:sqlite has no .transaction() helper; a dry run needs no lock at all and
    // a real run is wrapped explicitly so a partial purge can never be half-applied.
    const statements: Array<{ sql: string; cutoff: string | number }> = [];
    const scan = () => {
      for (const entry of RETENTION_PLAN) {
        if (!this.exists(entry.table)) {
          skipped.push(`${entry.table}:absent`);
          continue;
        }
        const cutoffMs = nowMs - entry.days * DAY_MS;
        const cutoff = entry.unit === 'epoch_ms' ? cutoffMs : new Date(cutoffMs).toISOString();
        const where = `${entry.column} IS NOT NULL AND ${entry.column} < ?`;
        const countRow = this.db
          .prepare(`SELECT count(*) AS n FROM ${entry.table} WHERE ${where}`)
          .get(cutoff) as { n: number };
        const n = Number(countRow?.n ?? 0);
        byTable[entry.table] = n;
        total += n;
        if (n > 0) statements.push({ sql: `DELETE FROM ${entry.table} WHERE ${where}`, cutoff });
      }
    };

    if (dryRun) {
      scan();
      return { dryRun: true, total, byTable, skipped };
    }

    this.db.exec('BEGIN IMMEDIATE');
    try {
      scan();
      for (const statement of statements) this.db.prepare(statement.sql).run(statement.cutoff);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return { dryRun: false, total, byTable, skipped };
  }

  /** Read-only proof that a protected table was not touched by the last purge. */
  protectedCounts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const table of PROTECTED_TABLES) {
      if (!this.exists(table)) continue;
      const row = this.db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
      out[table] = Number(row?.n ?? 0);
    }
    return out;
  }
}
