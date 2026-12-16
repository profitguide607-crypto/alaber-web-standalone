const byService = new WeakMap();

// Test-only delivery configuration. Checkout and quote still run against real
// service implementations and enforce revisions, tenant scope and pricing.
export function reviewedFixtureCheckout(service, actor, address, key, company, warehouse,
  currency, coupon, price, items, recognition, revision) {
  const delivery = configureFixtureDelivery(service,company);
  let deliveries = byService.get(service);
  if (!deliveries) byService.set(service, deliveries = new Map());
  const requestKey = JSON.stringify([actor,key]);
  const prior = deliveries.get(requestKey);
  const quote = prior ?? service.checkoutQuote(actor,company,warehouse,delivery,coupon);
  const result = service.checkout(actor,address,key,company,warehouse,currency,coupon,price,items,
    recognition,revision ?? quote.cartRevision,delivery,quote.quoteHash);
  deliveries.set(requestKey, quote);
  return result;
}

export function configureFixtureDelivery(service, company) {
  const db = service.store.database;
  const id = `fixture-delivery-${company}`;
  const variant = `fixture-service-${company}`;
  if (!db.prepare('SELECT 1 FROM x7_delivery_methods WHERE id=?').get(id)) {
    const account = db.prepare(`SELECT id FROM accounts WHERE company_id=? AND
      account_type='revenue' AND is_posting=1 AND is_active=1 ORDER BY id LIMIT 1`).get(company);
    const functional = db.prepare('SELECT functional_currency FROM companies WHERE id=?').get(company);
    const category = db.prepare('SELECT category_id FROM products ORDER BY id LIMIT 1').get();
    db.prepare(`INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES(?,?,?,?,?,'active')`)
      .run(variant,category.category_id,variant,variant,'توصيل اختباري');
    db.prepare(`INSERT INTO product_variants(id,product_id,sku,name,item_kind) VALUES(?,?,?,?,'service')`)
      .run(variant,variant,variant,'QA Delivery');
    db.prepare(`INSERT INTO x7_delivery_methods(id,company_id,name,kind,fee_minor,currency,
      service_variant_id,revenue_account_id,active,revision,min_days,max_days,created_at_ms)
      VALUES(?,?,?,'flat',0,?,?,?,1,1,0,0,?)`)
      .run(id,company,'QA Delivery',functional.functional_currency,variant,account.id,Date.now());
  }
  return {id,revision:1};
}
