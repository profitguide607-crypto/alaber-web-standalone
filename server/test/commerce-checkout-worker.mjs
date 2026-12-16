import {DeliveryCategoriesService} from '../dist/shipping/delivery-categories.service.js';
import { parentPort, workerData } from 'node:worker_threads';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { SalesService } from '../dist/accounting/sales.service.js';
import { DatabaseService } from '../dist/database.service.js';
import { MarketplaceCommissionService } from '../dist/marketplace/marketplace-commission.service.js';
import { MarketplaceOfferService } from '../dist/marketplace/marketplace-offer.service.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';

const store = new DatabaseService(workerData.databasePath);
const accounting = new AccountingService(store);
const commerce = new CommerceService(store, new SalesService(store, accounting),
  new MarketplaceOfferService(store, accounting), new MarketplaceCommissionService(store, accounting), new DeliveryCategoriesService(store, accounting), accounting);

parentPort.postMessage({ type: 'ready' });
await new Promise((resolve) => parentPort.once('message', resolve));
try {
  const order = commerce.checkout(workerData.userId, workerData.addressId, workerData.idempotencyKey,
    workerData.companyId, workerData.warehouseId, undefined, undefined, undefined, undefined,
    undefined, workerData.cartRevision, workerData.delivery, workerData.quoteHash);
  parentPort.postMessage({ type: 'result', result: { ok: true, orderId: order.id } });
} catch (error) {
  parentPort.postMessage({ type: 'result', result: { ok: false, status: error?.getStatus?.() ?? 500 } });
} finally {
  store.onModuleDestroy();
  parentPort.close();
}
