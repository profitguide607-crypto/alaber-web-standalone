import { postgresCatalogMigration } from './postgres-migrations-002-catalog';
import { postgresCommerceMigration } from './postgres-migrations-003-commerce';
import { postgresIdentityMigration } from './postgres-migrations-001-identity';
import {
  postgresLoginThrottlingMigration,
  postgresOrderReadPermissionMigration,
  postgresRefreshFamiliesMigration,
  postgresSessionsMigration,
  postgresSingleDefaultPriceListMigration,
} from './postgres-migrations-004-008';
import { postgresCompaniesAccountsMigration } from './postgres-migrations-009-companies-accounts';
import type { PostgresMigration } from './postgres-migration-runner';

export const POSTGRES_MIGRATIONS: readonly PostgresMigration[] = Object.freeze([
  { id: '001_identity', sql: postgresIdentityMigration },
  { id: '002_catalog', sql: postgresCatalogMigration },
  { id: '003_commerce', sql: postgresCommerceMigration },
  { id: '004_sessions', sql: postgresSessionsMigration },
  { id: '005_order_read_permission', sql: postgresOrderReadPermissionMigration },
  { id: '006_login_throttling', sql: postgresLoginThrottlingMigration },
  { id: '007_refresh_families', sql: postgresRefreshFamiliesMigration },
  { id: '008_single_default_price_list', sql: postgresSingleDefaultPriceListMigration },
  { id: '009_companies_accounts', sql: postgresCompaniesAccountsMigration },
]);
