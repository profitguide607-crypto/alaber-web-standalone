export interface PostgresConfig {
  readonly connectionString: string;
  readonly ssl: boolean | { rejectUnauthorized: boolean };
  readonly maxConnections: number;
}

export function readPostgresConfig(env: NodeJS.ProcessEnv = process.env): PostgresConfig | null {
  const connectionString = env.POSTGRES_DATABASE_URL?.trim();
  if (!connectionString) return null;
  const sslMode = env.POSTGRES_SSL?.trim().toLowerCase();
  const ssl = sslMode === 'false' || sslMode === '0'
    ? false
    : { rejectUnauthorized: env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== 'false' };
  const maxConnections = Number.parseInt(env.POSTGRES_POOL_MAX ?? '10', 10);
  if (!Number.isSafeInteger(maxConnections) || maxConnections < 1 || maxConnections > 100) {
    throw new Error('POSTGRES_POOL_MAX must be an integer between 1 and 100');
  }
  return { connectionString, ssl, maxConnections };
}
