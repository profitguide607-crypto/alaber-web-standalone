import { createHash } from 'node:crypto';

import { Pool, type PoolClient } from 'pg';

import { readPostgresConfig, type PostgresConfig } from './postgres-config';

export interface PostgresMigration {
  readonly id: string;
  readonly sql: string;
}

export interface PostgresMigrationState {
  readonly id: string;
  readonly checksum: string;
  readonly appliedAt: string;
}

export interface PostgresMigrationReport {
  readonly configured: boolean;
  readonly applied: readonly string[];
  readonly alreadyApplied: readonly string[];
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

export class PostgresMigrationRunner {
  readonly pool: Pool;
  readonly migrations: readonly PostgresMigration[];

  constructor(
    migrations: readonly PostgresMigration[],
    config: PostgresConfig | null = readPostgresConfig(),
  ) {
    this.migrations = migrations;
    this.pool = new Pool(config ? {
      connectionString: config.connectionString,
      ssl: config.ssl,
      max: config.maxConnections,
    } : { max: 1 });
    this.configured = config !== null;
  }

  readonly configured: boolean;

  async migrate(): Promise<PostgresMigrationReport> {
    if (!this.configured) return { configured: false, applied: [], alreadyApplied: [] };
    const client = await this.pool.connect();
    let advisoryLockHeld = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtext('alaber:postgres:migrations'))");
      advisoryLockHeld = true;
      await this.ensureHistoryTable(client);
      const appliedRows = await client.query<PostgresMigrationState>(
        'SELECT id, checksum, applied_at AS "appliedAt" FROM postgres_schema_migrations ORDER BY ordinal',
      );
      this.validateHistory(appliedRows.rows);
      const applied = new Set(appliedRows.rows.map(row => row.id));
      const newlyApplied: string[] = [];
      const alreadyApplied: string[] = [];
      for (const [ordinal, migration] of this.migrations.entries()) {
        const expectedChecksum = checksum(migration.sql);
        if (applied.has(migration.id)) {
          alreadyApplied.push(migration.id);
          continue;
        }
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            `INSERT INTO postgres_schema_migrations(id, ordinal, checksum)
             VALUES ($1, $2, $3)`,
            [migration.id, ordinal + 1, expectedChecksum],
          );
          await client.query('COMMIT');
          newlyApplied.push(migration.id);
          applied.add(migration.id);
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      }
      return { configured: true, applied: newlyApplied, alreadyApplied };
    } finally {
      if (advisoryLockHeld) {
        await client.query("SELECT pg_advisory_unlock(hashtext('alaber:postgres:migrations'))");
      }
      client.release();
    }
  }

  async health(): Promise<boolean> {
    if (!this.configured) return false;
    const result = await this.pool.query<{ ok: number }>('SELECT 1 AS ok');
    return result.rows[0]?.ok === 1;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async ensureHistoryTable(client: PoolClient): Promise<void> {
    await client.query(`
      CREATE TABLE IF NOT EXISTS postgres_schema_migrations (
        id TEXT PRIMARY KEY,
        ordinal INTEGER NOT NULL UNIQUE,
        checksum TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);
  }

  private validateHistory(rows: readonly PostgresMigrationState[]): void {
    if (rows.length > this.migrations.length) {
      throw new Error('PostgreSQL migration history contains unknown entries');
    }
    for (const [index, row] of rows.entries()) {
      const expected = this.migrations[index];
      if (!expected || row.id !== expected.id) {
        throw new Error('PostgreSQL migration history contains a gap or out-of-order entry');
      }
      if (row.checksum !== checksum(expected.sql)) {
        throw new Error(`Applied PostgreSQL migration changed: ${expected.id}`);
      }
    }
  }
}
