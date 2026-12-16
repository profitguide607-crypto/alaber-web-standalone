// سياسة الترحيل (سارية من الجولة 78):
// - كل ترحيل يُطبَّق بالتسلسل عند الإقلاع.
// - OWNER_DEFERRED_MIGRATIONS أُزيلت نهائيًا.
// - أي ترحيل جديد يتطلب موافقة كتابية من ملك النطاق مسبقًا.
// - ممنوع إعادة آلية الحظر/فكّ الحظر.
import { nativeDefinitionReconciliationMigration } from './migrations/083_native_definition_reconciliation';
import { returnRefundLinkMigration } from './migrations/084_return_refund_link';
import { nativeIdentityReconciliationMigration } from './migrations/082_native_identity_reconciliation';
import { nativePermissionReconciliationMigration } from './migrations/081_native_permission_reconciliation';
import { nativePermissionImportMigration } from './migrations/080_native_permission_import';
import { nativeDefinitionImportMigration } from './migrations/079_native_definition_import';
import { nativeIdentityImportMigration } from './migrations/078_native_identity_import';
import { guestAccountLinksMigration } from './migrations/077_guest_account_links';
import { devicePairingMigration } from './migrations/076_device_pairing';
import { customerReturnIntakeMigration } from './migrations/075_customer_return_intake';
import { assistantAssignableRolesMigration } from './migrations/074_assistant_assignable_roles';
import { assistantScreenPermissionsMigration } from './migrations/073_assistant_screen_permissions';
import { chatLocalMigration } from './migrations/072_chat_local';
import { chatEngineMigration } from './migrations/071_chat_engine';
import { nativeMessagingMigration } from './migrations/070_native_messaging';
import { companyStorefrontMigration } from './migrations/069_company_storefront';
import { paymentDestinationProfilesMigration } from './migrations/068_payment_destination_profiles';
import { commercialPolicyMigration } from './migrations/067_commercial_policy';
import { commandDecisionsMigration } from './migrations/066_command_decisions';
import { aftercareSettlementMigration } from './migrations/065_aftercare_settlement';
import { deliveryCheckoutContractMigration } from './migrations/064_delivery_checkout_contract';
import { matchesMigrationChecksum } from './migration-compatibility';
import { accountContactAliasesMigration } from './migrations/063_account_contact_aliases';
import { customerReceiptsMigration } from './migrations/062_customer_receipts';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { catalogMigration } from './migrations/002_catalog';
import { commerceMigration } from './migrations/003_commerce';
import { identityMigration } from './migrations/001_identity';
import { sessionsMigration } from './migrations/004_sessions';
import { orderReadPermissionMigration } from './migrations/005_order_read_permission';
import { loginThrottlingMigration } from './migrations/006_login_throttling';
import { refreshFamiliesMigration } from './migrations/007_refresh_families';
import { singleDefaultPriceListMigration } from './migrations/008_single_default_price_list';
import { companiesAccountsMigration } from './migrations/009_companies_accounts';
import { warehouseInventoryMigration } from './migrations/010_warehouse_inventory';
import { doubleEntryMigration } from './migrations/011_double_entry';
import { salesInvoicesMigration } from './migrations/012_sales_invoices';
import { guestSessionsMigration } from './migrations/013_guest_sessions';
import { inventoryLedgerMigration } from './migrations/014_inventory_ledger';
import { inventoryPeriodReturnsMigration } from './migrations/015_inventory_period_returns';
import { companyProductPricesMigration } from './migrations/016_company_product_prices';
import { multiCurrencyMigration } from './migrations/017_multi_currency';
import { costCentersMigration } from './migrations/018_cost_centers';
import { catalogImagesMigration } from './migrations/019_catalog_images';
import { marketplaceSourcingMigration } from './migrations/020_marketplace_sourcing';
import { marketplaceOfferEngineMigration } from './migrations/021_marketplace_offer_engine';
import { orderOfferApplicationMigration } from './migrations/022_order_offer_application';
import { commissionEngineMigration } from './migrations/023_commission_engine';
import { purchaseReceiptsLotsMigration } from './migrations/024_purchase_receipts_lots';
import { purchaseOrderApprovalsMigration } from './migrations/025_purchase_order_approvals';
import { purchaseReceiptVariancesMigration } from './migrations/026_purchase_receipt_variances';
import { purchaseReturnsMigration } from './migrations/027_purchase_returns';
import { supplierPaymentsMigration } from './migrations/028_supplier_payments';
import { externalConnectorsMigration } from './migrations/029_external_connectors';
import { bankAccountsMigration } from './migrations/030_bank_accounts';
import { alaberConnectMigration } from './migrations/031_alaber_connect';
import { alaberConnectSchemaMigration } from './migrations/032_alaber_connect_schema';
import { companyScopedRolesMigration } from './migrations/033_company_scoped_roles';
import { manualShipmentsMigration } from './migrations/034_manual_shipments';
import { syncTransportMigration } from './migrations/035_sync_transport';
import { syncCompanyScopeMigration } from './migrations/036_sync_company_scope';
import { programDevicesMigration } from './migrations/037_program_devices';
import { companyProfileMigration } from './migrations/038_company_profile';
import { catalogIdentifiersMigration } from './migrations/039_catalog_identifiers';
import { manualSalesSourceMigration } from './migrations/040_manual_sales_source';
import { yerCurrencyMigration } from './migrations/041_yer_currency';
import { clearCatalogPricesMigration } from './migrations/042_clear_catalog_prices';
import { taxPolicyEngineMigration } from './migrations/043_tax_policy_engine';
import { taxPostingDocumentsMigration } from './migrations/044_tax_posting_documents';
import { securityHardeningMigration } from './migrations/045_security_hardening';
import { taxPolicyVersionsMigration } from './migrations/046_tax_policy_versions';
import { syncEntityLocksMigration } from './migrations/047_sync_entity_locks';
import { genericCompanyLabelsMigration } from './migrations/048_generic_company_labels';
import { companyScopedCustomerAccountsMigration } from './migrations/049_company_scoped_customer_accounts';
import { customerPaymentsMigration } from './migrations/050_customer_payments';
import { notificationsMigration } from './migrations/051_notifications';
import { walletAccountsMigration } from './migrations/052_wallet_accounts';
import { paymentIntentsMigration } from './migrations/053_payment_intents';
import { multiCurrencyAccountsMigration } from './migrations/054_multi_currency_accounts';
import { notificationOutboxMigration } from './migrations/055_notification_outbox';
import { invoiceTaxReconciliationMigration } from './migrations/056_invoice_tax_reconciliation';
import { invoiceSettlementMethodMigration } from './migrations/057_invoice_settlement_method';
import { screenPermissionsMigration } from './migrations/058_screen_permissions';
import { catalogAlbumAndTypesMigration } from './migrations/059_catalog_album_and_types';
import { customerWhatsappRegistrationMigration } from './migrations/060_customer_whatsapp_registration';
import { deliveryAndShipmentsMigration } from './migrations/061_delivery_and_shipments';

export const MIGRATIONS = [
  { id: '001_identity', sql: identityMigration },
  { id: '002_catalog', sql: catalogMigration },
  { id: '003_commerce', sql: commerceMigration },
  { id: '004_sessions', sql: sessionsMigration },
  { id: '005_order_read_permission', sql: orderReadPermissionMigration },
  { id: '006_login_throttling', sql: loginThrottlingMigration },
  { id: '007_refresh_families', sql: refreshFamiliesMigration },
  { id: '008_single_default_price_list', sql: singleDefaultPriceListMigration },
  { id: '009_companies_accounts', sql: companiesAccountsMigration },
  { id: '010_warehouse_inventory', sql: warehouseInventoryMigration },
  { id: '011_double_entry', sql: doubleEntryMigration },
  { id: '012_sales_invoices', sql: salesInvoicesMigration },
  { id: '013_guest_sessions', sql: guestSessionsMigration },
  { id: '014_inventory_ledger', sql: inventoryLedgerMigration },
  { id: '015_inventory_period_returns', sql: inventoryPeriodReturnsMigration },
  { id: '016_company_product_prices', sql: companyProductPricesMigration },
  { id: '017_multi_currency', sql: multiCurrencyMigration },
  { id: '018_cost_centers', sql: costCentersMigration },
  { id: '019_catalog_images', sql: catalogImagesMigration },
  { id: '020_marketplace_sourcing', sql: marketplaceSourcingMigration },
  { id: '021_marketplace_offer_engine', sql: marketplaceOfferEngineMigration },
  { id: '022_order_offer_application', sql: orderOfferApplicationMigration },
  { id: '023_commission_engine', sql: commissionEngineMigration },
  { id: '024_purchase_receipts_lots', sql: purchaseReceiptsLotsMigration },
  { id: '025_purchase_order_approvals', sql: purchaseOrderApprovalsMigration },
  { id: '026_purchase_receipt_variances', sql: purchaseReceiptVariancesMigration },
  { id: '027_purchase_returns', sql: purchaseReturnsMigration },
  { id: '028_supplier_payments', sql: supplierPaymentsMigration },
  { id: '029_external_connectors', sql: externalConnectorsMigration },
  { id: '030_bank_accounts', sql: bankAccountsMigration },
  { id: '031_alaber_connect', sql: alaberConnectMigration },
  { id: '032_alaber_connect_schema', sql: alaberConnectSchemaMigration },
  { id: '033_company_scoped_roles', sql: companyScopedRolesMigration },
  { id: '034_manual_shipments', sql: manualShipmentsMigration },
  { id: '035_sync_transport', sql: syncTransportMigration },
  { id: '036_sync_company_scope', sql: syncCompanyScopeMigration },
  { id: '037_program_devices', sql: programDevicesMigration },
  { id: '038_company_profile', sql: companyProfileMigration },
  { id: '039_catalog_identifiers', sql: catalogIdentifiersMigration },
  { id: '040_manual_sales_source', sql: manualSalesSourceMigration },
  { id: '041_yer_currency', sql: yerCurrencyMigration },
  { id: '042_clear_catalog_prices', sql: clearCatalogPricesMigration },
  { id: '043_tax_policy_engine', sql: taxPolicyEngineMigration },
  { id: '044_tax_posting_documents', sql: taxPostingDocumentsMigration },
  { id: '045_security_hardening', sql: securityHardeningMigration },
  { id: '046_tax_policy_versions', sql: taxPolicyVersionsMigration },
  { id: '047_sync_entity_locks', sql: syncEntityLocksMigration },
  { id: '048_generic_company_labels', sql: genericCompanyLabelsMigration },
  { id: '049_company_scoped_customer_accounts', sql: companyScopedCustomerAccountsMigration },
  { id: '050_customer_payments', sql: customerPaymentsMigration },
  { id: '051_notifications', sql: notificationsMigration },
  { id: '052_wallet_accounts', sql: walletAccountsMigration },
  { id: '053_payment_intents', sql: paymentIntentsMigration },
  { id: '054_multi_currency_accounts', sql: multiCurrencyAccountsMigration },
  { id: '055_notification_outbox', sql: notificationOutboxMigration },
  { id: '056_invoice_tax_reconciliation', sql: invoiceTaxReconciliationMigration },
  { id: '057_invoice_settlement_method', sql: invoiceSettlementMethodMigration },
  { id: '058_screen_permissions', sql: screenPermissionsMigration },
  { id: '059_catalog_album_and_types', sql: catalogAlbumAndTypesMigration },
  { id: '060_customer_whatsapp_registration', sql: customerWhatsappRegistrationMigration },
  { id: '061_delivery_and_shipments', sql: deliveryAndShipmentsMigration },
  { id: '062_customer_receipts', sql: customerReceiptsMigration },
  { id: '063_account_contact_aliases', sql: accountContactAliasesMigration },
  { id: '064_delivery_checkout_contract', sql: deliveryCheckoutContractMigration },
  { id: '065_aftercare_settlement', sql: aftercareSettlementMigration },
      { id: '066_command_decisions', sql: commandDecisionsMigration },
  { id: '067_commercial_policy', sql: commercialPolicyMigration },
  { id: '068_payment_destination_profiles', sql: paymentDestinationProfilesMigration },
  { id: '069_company_storefront', sql: companyStorefrontMigration },
  { id: '070_native_messaging', sql: nativeMessagingMigration },
  { id: '071_chat_engine', sql: chatEngineMigration },
  { id: '072_chat_local', sql: chatLocalMigration },
    { id: '073_assistant_screen_permissions', sql: assistantScreenPermissionsMigration },
    { id: '074_assistant_assignable_roles', sql: assistantAssignableRolesMigration },
    { id: '075_customer_return_intake', sql: customerReturnIntakeMigration },
  { id: '076_device_pairing', sql: devicePairingMigration },
  { id: '077_guest_account_links', sql: guestAccountLinksMigration },
  { id: '078_native_identity_import', sql: nativeIdentityImportMigration },
  { id: '079_native_definition_import', sql: nativeDefinitionImportMigration },
  { id: '080_native_permission_import', sql: nativePermissionImportMigration },
  { id: '081_native_permission_reconciliation', sql: nativePermissionReconciliationMigration },
  { id: '082_native_identity_reconciliation', sql: nativeIdentityReconciliationMigration },
  { id: '083_native_definition_reconciliation', sql: nativeDefinitionReconciliationMigration },
  { id: '084_return_refund_link', sql: returnRefundLinkMigration },
] as const;

export const MIGRATION_MANIFEST = MIGRATIONS.map(({ id, sql }) => ({
  id,
  checksum: createHash('sha256').update(sql).digest('hex'),
})) as ReadonlyArray<{ id: string; checksum: string }>;

export function validateMigrationHistory(
  rows: ReadonlyArray<{ id: string; checksum: string }>,
): void {
  if (rows.length !== MIGRATION_MANIFEST.length) {
    throw new Error('Database migration history does not match the current manifest');
  }
  for (let index = 0; index < rows.length; index += 1) {
    const expected = MIGRATION_MANIFEST[index];
    const actual = rows[index];
    if (actual.id !== expected.id || !matchesMigrationChecksum(expected.id, actual.checksum, expected.checksum)) {
      throw new Error(`Database migration drift detected at ${expected.id}`);
    }
  }
}

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  readonly database: DatabaseSync;

  constructor(
    @Optional() @Inject('SQLITE_PATH') filePath?: string,
  ) {
    filePath ??= process.env.SQLITE_DATABASE_PATH ?? './data/alaber.sqlite';
    const absolutePath = filePath === ':memory:' ? filePath : resolve(process.cwd(), filePath);
    if (absolutePath !== ':memory:') mkdirSync(dirname(absolutePath), { recursive: true });
    this.database = new DatabaseSync(absolutePath);
    this.database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  migrate(): void {
    this.runMigrations();
  }

  private runMigrations(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `);
    const appliedMigrations = this.database.prepare(
      'SELECT id, checksum FROM schema_migrations ORDER BY rowid',
    ).all() as Array<{ id: string; checksum: string }>;
    for (const [index, applied] of appliedMigrations.entries()) {
      const expected = MIGRATION_MANIFEST.find((migration) => migration.id === applied.id);
      if (!expected) throw new Error('Database migration history contains unknown entries');
      if (MIGRATION_MANIFEST[index]?.id !== applied.id) {
        throw new Error('Database migration history contains a gap or out-of-order entry');
      }
      if (!matchesMigrationChecksum(expected.id, applied.checksum, expected.checksum)) {
        throw new Error(`Applied migration changed: ${expected.id}`);
      }
    }
    for (const [index, migration] of MIGRATIONS.entries()) {
      const checksum = MIGRATION_MANIFEST[index].checksum;
      const applied = this.database.prepare(
        'SELECT checksum FROM schema_migrations WHERE id = ?',
      ).get(migration.id) as { checksum: string } | undefined;
      if (applied) {
        if (!matchesMigrationChecksum(migration.id, applied.checksum, checksum)) throw new Error(`Applied migration changed: ${migration.id}`);
        continue;
      }
      this.database.exec('BEGIN IMMEDIATE');
      let alreadyApplied = false;
      try {
        // Another process may have committed this migration while this process
        // was waiting for BEGIN IMMEDIATE. Re-read under the lock, not before it.
        const locked = this.database.prepare(
          'SELECT checksum FROM schema_migrations WHERE id = ?',
        ).get(migration.id) as { checksum: string } | undefined;
        if (locked) {
          if (!matchesMigrationChecksum(migration.id, locked.checksum, checksum)) throw new Error(`Applied migration changed: ${migration.id}`);
          alreadyApplied = true;
        } else {
          this.database.exec(migration.sql);
          this.database.prepare('INSERT INTO schema_migrations(id,checksum) VALUES (?,?)')
            .run(migration.id, checksum);
        }
        this.database.exec('COMMIT');
      } catch (error) {
        this.database.exec('ROLLBACK');
        throw error;
      }
      if (alreadyApplied) continue;
    }
  }

  health(): boolean {
    const result = this.database.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const foreignKeys = this.database.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    return result.integrity_check === 'ok' && foreignKeys.foreign_keys === 1;
  }

  onModuleDestroy(): void {
    this.database.close();
  }
}
