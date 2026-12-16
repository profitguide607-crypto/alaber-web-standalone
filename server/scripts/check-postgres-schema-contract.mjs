import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = new URL('../', import.meta.url).pathname;
const migrationFiles = [
  ['001_identity', 'postgres-migrations-001-identity.ts', ['users', 'roles', 'permissions', 'user_roles', 'role_permissions']],
  ['002_catalog', 'postgres-migrations-002-catalog.ts', ['categories', 'brands', 'products', 'product_images', 'product_variants', 'price_lists', 'product_prices', 'inventory']],
  ['003_commerce', 'postgres-migrations-003-commerce.ts', ['carts', 'cart_items', 'customer_addresses', 'orders', 'order_items', 'audit_log', 'idempotency_records']],
  ['004_sessions', 'postgres-migrations-004-008.ts', ['refresh_sessions']],
  ['006_login_throttling', 'postgres-migrations-004-008.ts', ['login_attempts']],
  ['009_companies_accounts', 'postgres-migrations-009-companies-accounts.ts', ['companies', 'accounts', 'warehouses', 'user_company_access', 'customers', 'credit_applications', 'fiscal_periods']],
];
for (const [id, filename, tables] of migrationFiles) {
  const source = await readFile(join(root, 'src', 'postgres', filename), 'utf8');
  for (const table of tables) {
    if (!new RegExp(`CREATE TABLE ${table}\\b`).test(source)) {
      throw new Error(`${id} is missing PostgreSQL table ${table}`);
    }
  }
  if (/node:sqlite|PRAGMA|sqlite_master|AUTOINCREMENT/.test(source)) {
    throw new Error(`${id} contains SQLite-only syntax`);
  }
}
const runner = await readFile(join(root, 'src', 'postgres', 'postgres-migration-runner.ts'), 'utf8');
for (const required of ['postgres_schema_migrations', 'BEGIN', 'COMMIT', 'ROLLBACK', 'checksum']) {
  if (!runner.includes(required)) throw new Error(`PostgreSQL runner is missing ${required}`);
}
const registry = await readFile(join(root, 'src', 'postgres', 'postgres-migrations.ts'), 'utf8');
for (const id of ['001_identity', '002_catalog', '003_commerce', '004_sessions', '005_order_read_permission', '006_login_throttling', '007_refresh_families', '008_single_default_price_list', '009_companies_accounts']) {
  if (!registry.includes(`id: '${id}'`)) throw new Error(`PostgreSQL registry is missing ${id}`);
}
console.log(JSON.stringify({ status: 'ok', implementedMigrations: migrationFiles.map(([id]) => id), businessDataCreated: false }));
