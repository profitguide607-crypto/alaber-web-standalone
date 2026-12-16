import { BadRequestException, Injectable } from '@nestjs/common';
import { AccountingService } from '../accounting/accounting.service';
import { CurrencyService } from '../accounting/currency.service';
import { SalesService } from '../accounting/sales.service';
import { BankAccountsService } from '../accounting/bank-accounts.service';
import { CostCenterService } from '../accounting/cost-centers.service';
import { InventoryService } from '../accounting/inventory.service';
import { CatalogAdminService } from '../catalog/catalog-admin.service';
import { CatalogImageService } from '../catalog/catalog-image.service';
import { AlaberConnectService } from '../connect/alaber-connect.service';
import { PurchaseOrderService } from '../purchasing/purchase-order.service';
import { SyncOperationDto } from './sync.dto';
import { CommerceSyncApplier } from './commerce-sync-applier';

@Injectable()
export class SyncDomainApplier {
  constructor(
    private readonly inventory: InventoryService,
    private readonly accounting: AccountingService,
    private readonly currency: CurrencyService,
    private readonly sales: SalesService,
    private readonly banks: BankAccountsService,
    private readonly centers: CostCenterService,
    private readonly purchases: PurchaseOrderService,
    private readonly catalog: CatalogAdminService,
    private readonly images: CatalogImageService,
    private readonly connect: AlaberConnectService,
    private readonly commerce: CommerceSyncApplier,
  ) {}

  // Only audited, synchronous, single-connection paths can participate in the
  // atomic sync envelope. Async connector/assistant work needs its canonical
  // endpoint; never start it and then try to roll back after an await.
  canApplyAtomically(operation: SyncOperationDto): boolean {
    return new Set([
      'address', 'cart_line', 'order', 'inventory_receipt', 'inventory_adjustment',
      'warehouse', 'payment_receipt', 'receipt', 'manual_sales_invoice',
      'supplier_payment', 'purchase_receipt', 'purchase_operation', 'bank_account',
      'company_profile', 'company_currency', 'exchange_rate', 'admin_category',
      'admin_product', 'admin_price', 'admin_image', 'cost_center',
      'cost_assignment', 'cost_access',
    ]).has(operation.entityType);
  }

  apply(userId: string, operation: SyncOperationDto): unknown | Promise<unknown> {
    const payload = operation.payload;
    const companyId = operation.entityType === 'address'
      ? (this.string(payload, 'companyId') ?? this.string(payload, '_company') ?? '')
      : this.requiredCompany(payload);
    const key = this.string(payload, 'idempotencyKey') ?? operation.operationId;
    switch (operation.entityType) {
      case 'address':
      case 'cart_line':
      case 'order':
        return this.commerce.apply(userId, operation);
      case 'inventory_receipt':
        return this.inventory.receive(userId, companyId, this.required(payload, 'warehouseId'), {
          type: this.enumValue(payload, 'type', ['opening', 'purchase']) as 'opening' | 'purchase',
          reference: this.required(payload, 'reference'), lines: this.lines(payload), idempotencyKey: key,
          purchaseOrderId: this.string(payload, 'purchaseOrderId'),
        });
      case 'inventory_adjustment':
        return this.inventory.adjust(userId, companyId, this.required(payload, 'warehouseId'), {
          direction: this.enumValue(payload, 'direction', ['increase', 'decrease']) as 'increase' | 'decrease',
          reference: this.required(payload, 'reference'), variantId: this.required(payload, 'variantId'),
          quantity: this.positiveInt(payload, 'quantity'), unitCostMinor: this.optionalInt(payload, 'unitCostMinor'), idempotencyKey: key,
        });
      case 'warehouse':
        return this.inventory.createWarehouse(userId, companyId, {
          code: this.required(payload, 'code'), nameAr: this.required(payload, 'nameAr'),
          nameEn: this.required(payload, 'nameEn'), storefrontEnabled: this.boolean(payload, 'storefrontEnabled'),
        });
      case 'payment_receipt':
      case 'receipt':
        return this.accounting.recordReceipt(userId, companyId, {
          invoiceId: this.required(payload, 'invoiceId'), amountMinor: this.positiveInt(payload, 'amountMinor'),
          currency: this.string(payload, 'currency'), method: this.required(payload, 'method'),
          bankAccountId: this.string(payload, 'bankAccountId'), idempotencyKey: key,
        });
      case 'manual_sales_invoice':
        return this.sales.createManualInvoice(userId, companyId, {
          warehouseId: this.required(payload, 'warehouseId'), customerId: this.required(payload, 'customerId'),
          paymentMethod: this.enumValue(payload, 'paymentMethod', ['cash', 'credit']) as 'cash'|'credit',
          lines: this.lines(payload).map(line => ({
            variantId: this.required(line, 'variantId'), quantity: this.positiveInt(line, 'quantity'),
            unitPriceMinor: this.nonNegativeInt(line, 'unitPriceMinor'),
          })), idempotencyKey: key,
        });
      case 'supplier_payment':
        return this.purchases.paySupplier(userId, companyId, this.required(payload, 'orderId'), {
          reference: this.required(payload, 'reference'), paymentAccountId: this.required(payload, 'paymentAccountId'),
          amountMinor: this.positiveInt(payload, 'amountMinor'), idempotencyKey: key,
        });
      case 'purchase_receipt':
        return this.purchases.receive(userId, companyId, this.required(payload, 'orderId'), {
          warehouseId: this.required(payload, 'warehouseId'), reference: this.required(payload, 'reference'),
          lines: this.lines(payload), idempotencyKey: key,
        });
      case 'purchase_operation':
        return this.applyPurchaseOperation(userId, companyId, payload, key);
      case 'bank_account':
        return this.applyBankAccount(userId, companyId, operation.operation, payload);
      case 'company_profile':
        return this.applyCompanyProfile(userId, companyId, operation.operation, payload);
      case 'company_currency':
        if (operation.operation !== 'update') throw new BadRequestException('Unsupported company currency operation');
        return this.accounting.configureCurrency(userId, companyId, this.required(payload, 'currency'));
      case 'exchange_rate':
        if (operation.operation !== 'set-rate') throw new BadRequestException('Unsupported exchange rate operation');
        return this.currency.setRate(userId, companyId, {
          currency: this.required(payload, 'currency'),
          numerator: this.positiveInt(payload, 'numerator'),
          denominator: this.positiveInt(payload, 'denominator'),
          validFrom: this.required(payload, 'validFrom'),
        });
      case 'admin_category':
        return this.catalog.createCategory(userId, companyId, {
          id: this.string(payload, 'id'), slug: this.required(payload, 'slug'), nameAr: this.required(payload, 'nameAr'),
          nameEn: this.string(payload, 'nameEn'), sortOrder: this.optionalInt(payload, 'sortOrder'),
        });
      case 'admin_product':
        return this.applyAdminProduct(userId, companyId, operation.operation, payload);
      case 'admin_price':
        if (operation.operation !== 'set-price') throw new BadRequestException('Unsupported catalog price operation');
        return this.catalog.setPrice(userId, companyId, this.required(payload, 'variantId'), this.nonNegativeInt(payload, 'amountMinor'));
      case 'admin_image':
        return this.applyAdminImage(userId, companyId, operation.operation, payload);
      case 'cost_center':
        return this.centers.create(userId, companyId, {
          code: this.required(payload, 'code'), nameAr: this.required(payload, 'nameAr'), nameEn: this.required(payload, 'nameEn'),
          centerType: this.enumValue(payload, 'centerType', ['branch', 'department', 'project', 'other']) as 'branch' | 'department' | 'project' | 'other',
          parentId: this.string(payload, 'parentId'),
        });
      case 'cost_assignment':
        return this.centers.assignWarehouse(userId, companyId, this.required(payload, 'warehouseId'), this.string(payload, 'costCenterId') ?? null);
      case 'cost_access':
        return this.applyCostAccess(userId, companyId, operation.operation, payload);
      case 'connect_config':
        return this.applyConnectConfig(userId, payload);
      case 'assistant_message':
        // Legacy clients must not replay private chat content via background sync.
        // The interactive assistant endpoint remains the only explicit send path.
        throw new BadRequestException('assistant_message_explicit_send_required');
      default:
        throw new BadRequestException(`Unsupported sync domain entity: ${operation.entityType}`);
    }
  }

  private applyPurchaseOperation(userId: string, companyId: string, payload: Record<string, unknown>, key: string): unknown {
    const path = this.string(payload, 'path') ?? '';
    if (path === 'manual-invoices') return this.purchases.createManualInvoice(userId, companyId, {
      supplierPartnerId: this.required(payload, 'supplierPartnerId'), currency: this.required(payload, 'currency'), idempotencyKey: key, lines: this.lines(payload),
    });
    if (!path) return this.purchases.create(userId, companyId, {
      supplierPartnerId: this.required(payload, 'supplierPartnerId'), currency: this.required(payload, 'currency'), idempotencyKey: key, lines: this.lines(payload),
    });
    const [orderId, action] = path.split('/');
    if (!orderId || !action) throw new BadRequestException('Invalid purchase operation path');
    if (action === 'receive') return this.purchases.receive(userId, companyId, orderId, {
      warehouseId: this.required(payload, 'warehouseId'), reference: this.required(payload, 'reference'), lines: this.lines(payload), idempotencyKey: key,
    });
    if (action === 'return') return this.purchases.returnGoods(userId, companyId, orderId, {
      warehouseId: this.required(payload, 'warehouseId'), reference: this.required(payload, 'reference'), lines: this.lines(payload), idempotencyKey: key,
    });
    if (action === 'pay') return this.purchases.paySupplier(userId, companyId, orderId, {
      reference: this.required(payload, 'reference'), paymentAccountId: this.required(payload, 'paymentAccountId'), amountMinor: this.positiveInt(payload, 'amountMinor'), idempotencyKey: key,
    });
    if (action === 'submit') return this.purchases.submit(userId, companyId, orderId);
    if (action === 'approve') return this.purchases.approve(userId, companyId, orderId);
    if (action === 'order') return this.purchases.markOrdered(userId, companyId, orderId);
    throw new BadRequestException(`Unsupported purchase operation: ${action}`);
  }

  private applyBankAccount(userId: string, companyId: string, operation: string, payload: Record<string, unknown>): unknown {
    const id = this.string(payload, 'id');
    if (operation === 'create') return this.banks.create(userId, companyId, {
      code: this.required(payload, 'code'), nameAr: this.required(payload, 'nameAr'), nameEn: this.required(payload, 'nameEn'),
      bankName: this.required(payload, 'bankName'), accountLast4: this.required(payload, 'accountLast4'),
    });
    if (operation === 'set-active' && id) return this.banks.setActive(userId, companyId, id, this.boolean(payload, 'isActive'));
    throw new BadRequestException('Unsupported bank account operation');
  }

  private applyCompanyProfile(
    userId: string,
    companyId: string,
    operation: string,
    payload: Record<string, unknown>,
  ): unknown {
    if (operation !== 'update') {
      throw new BadRequestException('Unsupported company profile operation');
    }
    const nameAr = this.required(payload, 'nameAr');
    const nameEn = this.required(payload, 'nameEn');
    const logoUrl = this.string(payload, 'logoUrl');
    const addressLine = this.string(payload, 'addressLine');
    const city = this.string(payload, 'city');
    const countryCode = this.string(payload, 'countryCode');
    if (nameAr.length > 160 || nameEn.length > 160 ||
        (logoUrl?.length ?? 0) > 500 || (addressLine?.length ?? 0) > 240 ||
        (city?.length ?? 0) > 100 ||
        (countryCode !== undefined && !/^[A-Za-z]{2}$/.test(countryCode))) {
      throw new BadRequestException('Invalid company profile sync payload');
    }
    return this.accounting.updateCompanyProfile(userId, companyId, {
      nameAr, nameEn, logoUrl, addressLine, city, countryCode,
    });
  }

  private applyAdminProduct(userId: string, companyId: string, operation: string, payload: Record<string, unknown>): unknown {
    const productId = this.string(payload, 'id');
    if (operation === 'create') return this.catalog.createProduct(userId, companyId, {
      id: productId, categoryId: this.required(payload, 'categoryId'), sku: this.required(payload, 'sku'), slug: this.required(payload, 'slug'),
      nameAr: this.required(payload, 'nameAr'), nameEn: this.string(payload, 'nameEn'), descriptionAr: this.string(payload, 'descriptionAr'), variants: this.productVariants(payload),
    });
    if (operation === 'publish' && productId) return this.catalog.publishProduct(userId, companyId, productId);
    if (operation === 'update' && productId) return this.catalog.updateProduct(userId, companyId, productId, payload as any);
    throw new BadRequestException('Unsupported catalog product operation');
  }

  private applyAdminImage(userId: string, companyId: string, operation: string, payload: Record<string, unknown>): unknown {
    const productId = this.required(payload, 'productId');
    if (operation === 'delete') return this.images.remove(userId, companyId, productId, this.required(payload, 'imageId'));
    if (operation === 'create') return this.images.create(userId, companyId, productId, payload as any);
    if (operation === 'update') return this.images.update(userId, companyId, productId, this.required(payload, 'imageId'), payload as any);
    throw new BadRequestException('Unsupported catalog image operation');
  }

  private applyCostAccess(userId: string, companyId: string, operation: string, payload: Record<string, unknown>): unknown {
    const centerId = this.required(payload, 'centerId'); const targetUserId = this.required(payload, 'userId');
    if (operation === 'grant') return this.centers.grantAccess(userId, companyId, centerId, targetUserId);
    if (operation === 'revoke') return this.centers.revokeAccess(userId, companyId, centerId, targetUserId);
    throw new BadRequestException('Unsupported cost-center access operation');
  }

  private applyConnectConfig(userId: string, payload: Record<string, unknown>): Promise<unknown> | unknown {
    if (this.string(payload, 'storeApiUrl')) return this.connect.saveStore(userId, payload as any);
    const knowledgeFields = ['welcomeMessage', 'nonRegisteredMessage', 'returnPolicy', 'paymentMethods', 'shippingZones', 'storefrontUrl', 'appDownloadUrl', 'customPrompt'];
    if (knowledgeFields.some((field) => payload[field] !== undefined) || payload.features !== undefined || payload.faqs !== undefined) return this.connect.saveKnowledge(userId, payload as any);
    throw new BadRequestException('Unsupported connect configuration');
  }

  private requiredCompany(payload: Record<string, unknown>): string {
    return this.string(payload, 'companyId') ?? this.string(payload, 'company_id')
      ?? this.string(payload, '_company') ?? this.required(payload, 'merchantId');
  }
  private required(payload: Record<string, unknown>, key: string): string {
    const value = this.string(payload, key); if (!value) throw new BadRequestException(`Sync payload field ${key} is required`); return value;
  }
  private string(payload: Record<string, unknown>, key: string): string | undefined {
    const value = payload[key]; return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }
  private positiveInt(payload: Record<string, unknown>, key: string): number {
    const value = payload[key]; if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new BadRequestException(`Sync payload field ${key} must be a positive integer`); return value;
  }
  private nonNegativeInt(payload: Record<string, unknown>, key: string): number {
    const value = payload[key]; if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new BadRequestException(`Sync payload field ${key} must be a non-negative integer`); return value;
  }
  private optionalInt(payload: Record<string, unknown>, key: string): number | undefined {
    const value = payload[key]; if (value === undefined || value === null) return undefined; if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new BadRequestException(`Sync payload field ${key} must be a non-negative integer`); return value;
  }
  private boolean(payload: Record<string, unknown>, key: string): boolean {
    if (typeof payload[key] !== 'boolean') throw new BadRequestException(`Sync payload field ${key} must be boolean`); return payload[key] as boolean;
  }
  private enumValue(payload: Record<string, unknown>, key: string, allowed: string[]): string {
    const value = this.required(payload, key); if (!allowed.includes(value)) throw new BadRequestException(`Unsupported ${key}`); return value;
  }
  private lines(payload: Record<string, unknown>): any[] {
    const value = payload.lines; if (!Array.isArray(value) || value.length === 0 || value.length > 200 || value.some((line) => !line || typeof line !== 'object')) throw new BadRequestException('Sync payload lines must contain 1–200 objects'); return value as any[];
  }
  private productVariants(payload: Record<string, unknown>): any[] {
    const value = payload.variants; if (!Array.isArray(value) || value.length === 0 || value.length > 100 || value.some((v) => !v || typeof v !== 'object')) throw new BadRequestException('Product variants are required'); return value as any[];
  }
}
