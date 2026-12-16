import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ADDRESS_PROTOCOL, addressFields, addressFingerprint } from '../dist/commerce/address-mutation.js';
import { CART_PROTOCOL, cartFingerprint } from '../dist/commerce/cart-mutation.js';
import { CommerceService } from '../dist/commerce/commerce.service.js';
import { configureFixtureDelivery } from './reviewed-checkout-fixture.mjs';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { after, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';

import { app, base, request } from './api-http-fixture.mjs';

after(async () => app.close());

test('serves health and exposes the customer auth lifecycle over HTTP', async () => {
  const health = await request('/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.body.database, 'sqlite');

  const registration = await request('/auth/register', { method: 'POST', body: JSON.stringify({
    email: 'api-user@example.test', displayName: 'API Buyer', password: 'secure-password-123',
  }) });
  assert.equal(registration.response.status, 201);
  const accessToken = registration.body.accessToken;
  const firstRefresh = registration.body.refreshToken;
  assert.ok(accessToken);

  const profile = await request('/auth/me', { headers: { authorization: `Bearer ${accessToken}` } });
  assert.equal(profile.response.status, 200);
  assert.deepEqual(profile.body.companyRoles, []);
  assert.equal('roles' in profile.body,false);
  assert.equal('permissions' in profile.body,false);
  const initialSessions=await request('/auth/sessions',{headers:{authorization:`Bearer ${accessToken}`}});
  assert.equal(initialSessions.response.status,200);
  assert.equal(initialSessions.body.length,1);
  assert.equal(initialSessions.body[0].isCurrent,true);
  assert.equal('token_hash' in initialSessions.body[0],false);
  const cannotRevokeCurrent=await request(`/auth/sessions/${initialSessions.body[0].familyId}`,{
    method:'DELETE',headers:{authorization:`Bearer ${accessToken}`}});
  assert.equal(cannotRevokeCurrent.response.status,409,JSON.stringify(cannotRevokeCurrent.body));

  const login = await request('/auth/login', { method: 'POST', body: JSON.stringify({
    identifier: 'api-user@example.test', password: 'secure-password-123',
  }) });
  assert.equal(login.response.status, 201);
  const bothSessions=await request('/auth/sessions',{headers:{authorization:`Bearer ${accessToken}`}});
  assert.equal(bothSessions.body.length,2);
  const otherSession=bothSessions.body.find((session)=>!session.isCurrent);
  assert.ok(otherSession);
  const revokedSession=await request(`/auth/sessions/${otherSession.familyId}`,{
    method:'DELETE',headers:{authorization:`Bearer ${accessToken}`}});
  assert.equal(revokedSession.response.status,200);
  const rotated = await request('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: firstRefresh }) });
  assert.equal(rotated.response.status, 201);
  const replay = await request('/auth/refresh', { method: 'POST', body: JSON.stringify({ refreshToken: firstRefresh }) });
  assert.equal(replay.response.status, 401);
});

test('serves product catalog reads and rejects unauthenticated profile reads', async () => {
  const products = await request('/catalog/products');
  assert.equal(products.response.status, 200);
  assert.deepEqual(products.body.items, []);
  const unauthorized = await request('/auth/me');
  assert.equal(unauthorized.response.status, 401);
});

test('exposes active public brands and validates catalog sort and stock filters over HTTP', async () => {
  const db=app.get(DatabaseService).database;
  db.exec(`INSERT INTO brands(id,slug,name,is_active) VALUES
    ('api-public-brand','api-public-brand','API Public Brand',1),
    ('api-private-brand','api-private-brand','API Private Brand',0);
    INSERT INTO products(id,brand_id,sku,slug,name_ar,name_en,status,created_at) VALUES
      ('api-stocked-product','api-public-brand','API-CATALOG-1','api-catalog-stocked','A HTTP Catalog stocked','HTTP Catalog stocked','active','2025-02-01T00:00:00.000Z'),
      ('api-unstocked-product','api-public-brand','API-CATALOG-2','api-catalog-unstocked','B HTTP Catalog unstocked','HTTP Catalog unstocked','active','2025-01-01T00:00:00.000Z');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES
      ('api-stocked-variant','api-stocked-product','API-CATALOG-1-A','Stocked'),
      ('api-unstocked-variant','api-unstocked-product','API-CATALOG-2-A','Unstocked');`);
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status)
    VALUES('api-catalog-stock-manager','api-catalog-stock@example.test','hash','Catalog stock manager','active')`).run();
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  grantCompanyRole(db,'api-catalog-stock-manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('api-catalog-stock-manager','company-1')").run();
  new InventoryService(app.get(DatabaseService),new AccountingService(app.get(DatabaseService))).receive(
    'api-catalog-stock-manager','company-1','warehouse-company1-main',
    {type:'opening',reference:'Public catalog API test opening',idempotencyKey:'api-catalog-stock-opening-01',
      lines:[{variantId:'api-stocked-variant',quantity:3,unitCostMinor:100}]});

  const brands=await request('/catalog/brands');
  assert.equal(brands.response.status,200);
  const activeBrand=brands.body.find((brand)=>brand.slug==='api-public-brand');
  assert.equal(activeBrand.name,'API Public Brand');
  assert.deepEqual(Object.keys(activeBrand).sort(),['name','slug']);
  assert.equal(brands.body.some((brand)=>brand.slug==='api-private-brand'),false);

  const stocked=await request('/catalog/products?q=HTTP%20Catalog&sort=newest&inStockOnly=true&limit=1');
  assert.equal(stocked.response.status,200,JSON.stringify(stocked.body));
  assert.deepEqual(stocked.body.items.map((item)=>item.id),['api-stocked-product']);
  const all=await request('/catalog/products?q=HTTP%20Catalog&sort=name&inStockOnly=false');
  assert.equal(all.response.status,200);
  assert.deepEqual(all.body.items.map((item)=>item.id),['api-stocked-product','api-unstocked-product']);
  assert.equal((await request('/catalog/products?sort=created_at%20DESC')).response.status,400);
  assert.equal((await request('/catalog/products?inStockOnly=yes')).response.status,400);
});

test('customer directory and statement endpoints require company accounting access', async () => {
  const registration = await request('/auth/register', { method: 'POST', body: JSON.stringify({
    email: 'statement-api@example.test', displayName: 'Statement API Buyer', password: 'secure-password-123',
  }) });
  const token = registration.body.accessToken;
  const denied = await request('/companies/company-1/customers', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(denied.response.status, 403);
  const invoiceDenied = await request('/companies/company-1/invoices', {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(invoiceDenied.response.status, 403);

  const userId = app.get(DatabaseService).database.prepare(
    "SELECT id FROM users WHERE email='statement-api@example.test'",
  ).get().id;
  const db = app.get(DatabaseService).database;
  grantCompanyRole(db,userId,'role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
  const headers = { authorization: `Bearer ${token}` };
  const customers = await request('/companies/company-1/customers?q=Statement%20API', { headers });
  assert.equal(customers.response.status, 200);
  assert.equal(customers.body[0].display_name, 'Statement API Buyer');
  assert.equal('receivable_account_id' in customers.body[0], false);
  const openInvoices = await request('/companies/company-1/invoices', { headers });
  assert.equal(openInvoices.response.status, 200);
  assert.deepEqual(openInvoices.body, []);
  const statement = await request(`/companies/company-1/customers/${encodeURIComponent(`customer:user:${userId}:company-1`)}/statement?from=2026-01-01&to=2026-01-31`, { headers });
  assert.equal(statement.response.status, 200);
  assert.equal(statement.body.openingBalanceMinor, 0);
  assert.equal(statement.body.closingBalanceMinor, 0);
  const invalidLimit = await request('/companies/company-1/customers?limit=101', { headers });
  assert.equal(invalidLimit.response.status, 400);
});

test('bank-account API creates posting assets only for company managers and masks account details', async () => {
  const registration = await request('/auth/register', { method: 'POST', body: JSON.stringify({
    email: 'bank-admin-api@example.test', displayName: 'Bank Admin API', password: 'secure-password-123',
  }) });
  const userId = app.get(DatabaseService).database.prepare(
    "SELECT id FROM users WHERE email='bank-admin-api@example.test'",
  ).get().id;
  const db = app.get(DatabaseService).database;
  grantCompanyRole(db,userId,'role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
  const headers = { authorization: `Bearer ${registration.body.accessToken}` };
  const created = await request('/companies/company-1/bank-accounts', { method: 'POST', headers,
    body: JSON.stringify({ code: '1120', nameAr: 'بنك API', nameEn: 'API Bank', bankName: 'Example Bank', accountLast4: '7314' }) });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.account_last4, '7314');
  assert.equal('account_number' in created.body, false);
  const listed = await request('/companies/company-1/bank-accounts', { headers });
  assert.equal(listed.response.status, 200);
  assert.equal(listed.body.some((item) => item.id === created.body.id), true);
  const deactivated = await request(`/companies/company-1/bank-accounts/${created.body.id}`, {
    method: 'PATCH', headers, body: JSON.stringify({ isActive: false }),
  });
  assert.equal(deactivated.response.status, 200);
  assert.equal(deactivated.body.isActive, false);
  const invalidDigits = await request('/companies/company-1/bank-accounts', { method: 'POST', headers,
    body: JSON.stringify({ code: '1121', nameAr: 'بنك', nameEn: 'Bank', bankName: 'Example Bank', accountLast4: '12345' }) });
  assert.equal(invalidDigits.response.status, 400);
});

test('admin catalog API publishes only after each company has a valid price and returns isolated prices',async()=>{
  const db=app.get(DatabaseService).database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id IN ('company-1','company-2')").run();
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'catalog-admin@example.test',displayName:'Catalog Admin',password:'secure-password-123',
  })});
  const userId=db.prepare("SELECT id FROM users WHERE email='catalog-admin@example.test'").get().id;
  grantCompanyRole(db,userId,'role-admin');
  grantCompanyRole(db,userId,'role-admin','company-2');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1'),(?,'company-2')").run(userId,userId);
  const headers={authorization:`Bearer ${registration.body.accessToken}`};
  const category=await request('/catalog/companies/company-1/categories',{method:'POST',headers,
    body:JSON.stringify({slug:'isolated-care',nameAr:'عناية منفصلة'})});
  assert.equal(category.response.status,201);
  const product=await request('/catalog/companies/company-1/products',{method:'POST',headers,
    body:JSON.stringify({categoryId:category.body.id,sku:'ISO-1',slug:'isolated-product',nameAr:'منتج منفصل',
      variants:[{sku:'ISO-1-A',name:'الحجم الأول',priceMinor:1000}]})});
  assert.equal(product.response.status,201);
  const drafts=await request('/catalog/companies/company-1/drafts',{headers});
  assert.equal(drafts.response.status,200);assert.equal(drafts.body.items[0].id,product.body.id);
  const listed=await request('/catalog/companies/company-1/products?q=isolated',{headers});
  assert.equal(listed.response.status,200);assert.equal(listed.body.items[0].variant_id,product.body.variants[0].id);
  const edited=await request(`/catalog/companies/company-1/products/${product.body.id}`,{method:'PATCH',headers,
    body:JSON.stringify({nameAr:'منتج تم تعديله',nameEn:'Edited item',descriptionAr:'وصف محدث'})});
  assert.equal(edited.response.status,200,JSON.stringify(edited.body));
  const updatedList=await request('/catalog/companies/company-1/products?q=Edited%20item',{headers});
  assert.equal(updatedList.body.items[0].name_ar,'منتج تم تعديله');
  const recipes=await request('/catalog/companies/company-1/recipes',{headers});
  assert.equal(recipes.response.status,200);assert.deepEqual(recipes.body.items,[]);
  const publishBeforePrice=await request(`/catalog/companies/company-1/products/${product.body.id}/publish`,{method:'PATCH',headers,body:'{}'});
  assert.equal(publishBeforePrice.response.status,409,JSON.stringify(publishBeforePrice.body));
  const otherPrice=await request(`/catalog/companies/company-2/variants/${product.body.variants[0].id}/prices`,{method:'POST',headers,
    body:JSON.stringify({amountMinor:1500})});
  assert.equal(otherPrice.response.status,201);
  const published=await request(`/catalog/companies/company-1/products/${product.body.id}/publish`,{method:'PATCH',headers,body:'{}'});
  assert.equal(published.response.status,200);
  const alaber=await request('/catalog/products/isolated-product?companyId=company-1');
  const novaclear=await request('/catalog/products/isolated-product?companyId=company-2');
  assert.equal(alaber.body.variants[0].price_minor,1000);
  assert.equal(novaclear.body.variants[0].price_minor,1500);
});

test('creates an order through authenticated HTTP using server-side catalog prices', async () => {
  const db=app.get(DatabaseService).database;
  db.exec(`UPDATE companies SET functional_currency='JOD' WHERE id='company-1';
    INSERT INTO categories(id,slug,name_ar) VALUES('http-category','http-care','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('http-price','http','HTTP','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('http-product','http-category','HTTP-1','http-serum','مصل اختبار','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('http-variant','http-product','HTTP-1-30','30 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('http-price','http-variant',777);`);
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('http-stock-manager','stock@example.test','hash','Stock Manager','active')`).run();
  grantCompanyRole(db,'http-stock-manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('http-stock-manager','company-1')").run();
  new InventoryService(app.get(DatabaseService),new AccountingService(app.get(DatabaseService))).receive('http-stock-manager','company-1','warehouse-company1-main',
    {type:'opening',reference:'HTTP integration opening',idempotencyKey:'http-stock-opening-00001',lines:[{variantId:'http-variant',quantity:5,unitCostMinor:250}]});
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'checkout@example.test',displayName:'Checkout',password:'secure-password-123',
  })});
  const authHeader={authorization:`Bearer ${registration.body.accessToken}`};
  assert.equal(registration.response.status,201);
  const actorId=db.prepare('SELECT id FROM users WHERE email=?').get(registration.body.loginIdentifier).id;
  authHeader['x-commerce-owner']=actorId;
  const fields=addressFields({recipient:'Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Test street 123'});
  const id=randomUUID();
  const address=await request('/addresses',{method:'POST',headers:{...authHeader,'idempotency-key':`http-address-${id}`,
    'x-address-protocol':ADDRESS_PROTOCOL,'x-address-owner':actorId,'x-address-id':id,
    'x-address-hash':addressFingerprint({action:'create',id,actorId,fields})},body:JSON.stringify(fields)});
  assert.equal(address.response.status,201,JSON.stringify(address.body));
  const scope={companyId:'company-1',warehouseId:'warehouse-company1-main'};
  async function setCart(quantity){
    const current=await request('/cart',{headers:authHeader});
    assert.equal(current.response.status,200);
    const expectedRevision=current.response.headers.get('x-cart-revision');
    const body={...scope,variantId:'http-variant',quantity};
    const command={...body,actorId,action:'set',expectedRevision};
    return request('/cart/items',{method:'PUT',headers:{...authHeader,'idempotency-key':`http-cart-${randomUUID()}`,
      'x-cart-protocol':CART_PROTOCOL,'x-cart-owner':actorId,'x-cart-hash':cartFingerprint(command),'if-match':expectedRevision},body:JSON.stringify(body)});
  }
  const cart=await setCart(2);
  assert.equal(cart.response.status,200,JSON.stringify(cart.body));
  const delivery=configureFixtureDelivery(app.get(CommerceService),scope.companyId);
  const quote=await request('/checkout/quote',{method:'POST',headers:authHeader,body:JSON.stringify({...scope,delivery})});
  assert.equal(quote.response.status,201,JSON.stringify(quote.body));
  const checkoutBody={addressId:id,...scope,delivery,cartRevision:quote.body.cartRevision,reviewedQuoteHash:quote.body.quoteHash};
  const order=await request('/orders',{method:'POST',headers:{...authHeader,'idempotency-key':'http-order-key-00001'},body:JSON.stringify(checkoutBody)});
  assert.equal(order.response.status,201,JSON.stringify(order.body));
  assert.equal(order.body.company_id,'company-1');
  assert.equal(order.body.total_minor,1554);
  assert.equal(order.body.items.find(item=>item.sku_snapshot==='HTTP-1-30').unit_price_minor,777);
  const repeat=await request('/orders',{method:'POST',headers:{...authHeader,'idempotency-key':'http-order-key-00001'},body:JSON.stringify(checkoutBody)});
  assert.equal(repeat.body.id,order.body.id);
  const differentKeyPayload=await request('/orders',{method:'POST',headers:{...authHeader,'idempotency-key':'http-order-key-00001'},body:JSON.stringify({...checkoutBody,quoteCurrency:'USD'})});
  assert.equal(differentKeyPayload.response.status,409);
  const tooMuch=await setCart(6);
  assert.equal(tooMuch.response.status,409);
  const other=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'other@example.test',displayName:'Other',password:'secure-password-123',
  })});
  const forbidden=await request(`/orders/${order.body.id}`,{headers:{authorization:`Bearer ${other.body.accessToken}`}});
  assert.equal(forbidden.response.status,404);
  const staff=await request('/auth/register',{method:'POST',body:JSON.stringify({email:'print-staff@example.test',displayName:'Print staff',password:'secure-password-123'})});
  const staffId=db.prepare("SELECT id FROM users WHERE email='print-staff@example.test'").get().id;
  grantCompanyRole(db,staffId,'role-admin');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(staffId);
  const printHeaders={authorization:`Bearer ${staff.body.accessToken}`};
  for(const status of ['confirmed','processing']) {
    const changed=await request(`/orders/${order.body.id}/status`,{method:'PATCH',headers:printHeaders,body:JSON.stringify({status})});
    assert.equal(changed.response.status,200);
  }
  const unpaidShipment=await request(`/orders/${order.body.id}/status`,{method:'PATCH',headers:printHeaders,body:JSON.stringify({status:'shipped'})});
  assert.equal(unpaidShipment.response.status,409);
  assert.equal(db.prepare('SELECT status FROM orders WHERE id=?').get(order.body.id).status,'processing');
  assert.equal(db.prepare('SELECT count(*) AS n FROM shipments WHERE order_id=?').get(order.body.id).n,0);
  const payment=await request('/companies/company-1/receipts',{method:'POST',headers:{...printHeaders,'Idempotency-Key':'shipment-http-receipt-0001'},
    body:JSON.stringify({invoiceId:order.body.sales_invoice_id,amountMinor:order.body.total_minor,method:'cash'})});
  assert.equal(payment.response.status,201,JSON.stringify(payment.body));
  const shippedStatus=await request(`/orders/${order.body.id}/status`,{method:'PATCH',headers:printHeaders,body:JSON.stringify({status:'shipped'})});
  assert.equal(shippedStatus.response.status,200,JSON.stringify(shippedStatus.body));
  const shipped=await request(`/orders/${order.body.id}`,{headers:printHeaders});
  assert.equal(shipped.body.shipment.status,'in_transit');
  const failedDelivery=await request(`/orders/${order.body.id}/shipment/status`,{method:'PATCH',headers:printHeaders,
    body:JSON.stringify({status:'delivery_failed'})});
  assert.equal(failedDelivery.response.status,200);assert.equal(failedDelivery.body.status,'delivery_failed');
  const otherId=db.prepare("SELECT id FROM users WHERE email='other@example.test'").get().id;
  grantCompanyRole(db,otherId,'role-order-manager','company-2');
  const crossCompany=await request(`/orders/${order.body.id}/shipment/status`,{method:'PATCH',
    headers:{authorization:`Bearer ${other.body.accessToken}`},body:JSON.stringify({status:'in_transit'})});
  assert.equal(crossCompany.response.status,404);
  const retryDelivery=await request(`/orders/${order.body.id}/shipment/status`,{method:'PATCH',headers:printHeaders,
    body:JSON.stringify({status:'in_transit'})});
  assert.equal(retryDelivery.response.status,200);assert.equal(retryDelivery.body.status,'in_transit');
  const delivered=await request(`/orders/${order.body.id}/status`,{method:'PATCH',headers:printHeaders,
    body:JSON.stringify({status:'delivered'})});
  assert.equal(delivered.response.status,200);
  const shipmentAudit=db.prepare("SELECT count(*) AS n FROM audit_log WHERE action='shipment.status_changed' AND entity_id=?")
    .get(shipped.body.shipment.id).n;
  assert.equal(shipmentAudit,4);
  const pdf=await fetch(`${base}/companies/company-1/invoices/${order.body.sales_invoice_id}/print.pdf`,{headers:printHeaders});
  assert.equal(pdf.status,200);assert.match(pdf.headers.get('content-type'),/application\/pdf/);
  assert.equal(Buffer.from(await pdf.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
  const receipt=await fetch(`${base}/companies/company-1/invoices/${order.body.sales_invoice_id}/print.escpos`,{headers:printHeaders});
  assert.equal(receipt.status,200);assert.equal(new Uint8Array(await receipt.arrayBuffer())[0],0x1b);
});

test('serves guest session, cart and invoice checkout without a user account',async()=>{
  const session=await request('/guest/sessions',{method:'POST',body:JSON.stringify({companyId:'company-1',warehouseId:'warehouse-company1-main'})});
  assert.equal(session.response.status,201);assert.ok(session.body.sessionToken);
  const headers={'x-guest-session':session.body.sessionToken};
  const cart=await request('/guest/cart/items',{method:'PUT',headers,body:JSON.stringify({variantId:'http-variant',quantity:1})});
  assert.equal(cart.response.status,200);assert.equal(cart.body[0].quantity,1);
  const checkout=await request('/guest/orders',{method:'POST',headers:{...headers,'idempotency-key':'http-guest-key-00001'},body:JSON.stringify({
    recipient:'Guest Buyer',phone:'+962700000000',countryCode:'JO',city:'Amman',addressLine:'Guest delivery address',
  })});
  assert.equal(checkout.response.status,201);assert.equal(checkout.body.total_minor,777);assert.ok(checkout.body.invoice_number);
  const detail=await request(`/guest/orders/${checkout.body.id}`,{headers});
  assert.equal(detail.response.status,200);assert.equal(detail.body.id,checkout.body.id);
});

test('currency API isolates company rates and requires company authorization for reads and quotes',async()=>{
  const db=app.get(DatabaseService).database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'fx-api-admin@example.test',displayName:'FX API Admin',password:'secure-password-123',
  })});
  const userId=db.prepare("SELECT id FROM users WHERE email='fx-api-admin@example.test'").get().id;
  grantCompanyRole(db,userId,'role-admin');
  grantCompanyRole(db,userId,'role-admin','company-2');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
  const auth={authorization:`Bearer ${registration.body.accessToken}`};
  const createdCurrency=await request('/currencies',{method:'POST',headers:auth,body:JSON.stringify({
    code:'CAD',nameAr:'دولار كندي',nameEn:'Canadian Dollar',minorUnit:2,
  })});
  assert.equal(createdCurrency.response.status,201);assert.equal(createdCurrency.body.code,'CAD');
  assert.ok((await request('/currencies')).body.some(currency=>currency.code==='CAD'));
  const rate=await request('/companies/company-1/currencies/rates',{method:'POST',headers:auth,
    body:JSON.stringify({currency:'USD',numerator:71,denominator:100,validFrom:'2026-10-01T00:00:00.000Z'})});
  assert.equal(rate.response.status,201);
  const supported=await request('/companies/company-1/currencies',{headers:auth});
  assert.ok(supported.body.some(currency=>currency.code==='USD'));
  const anonymousRead=await request('/companies/company-1/currencies');
  assert.equal(anonymousRead.response.status,401);
  const quote=await request('/companies/company-1/currencies/quote',{method:'POST',headers:auth,body:JSON.stringify({
    fromCurrency:'JOD',toCurrency:'USD',amountMinor:1000,asOf:'2026-10-02T00:00:00.000Z',
  })});
  assert.equal(quote.response.status,201);assert.equal(quote.body.toAmountMinor,141);
  const anonymousQuote=await request('/companies/company-1/currencies/quote',{method:'POST',body:JSON.stringify({
    fromCurrency:'JOD',toCurrency:'USD',amountMinor:1000,asOf:'2026-10-02T00:00:00.000Z',
  })});
  assert.equal(anonymousQuote.response.status,401);
  const companies=await request('/catalog/companies');
  assert.ok(companies.body.some(company=>company.id==='company-1'&&company.currency==='JOD'));
  const unauthorized=await request('/companies/company-1/currencies/rates',{method:'POST',body:JSON.stringify({currency:'EUR',numerator:1,denominator:1})});
  assert.equal(unauthorized.response.status,401);
});

test('manual sales options API works for accounting users without inventory permission',async()=>{
  const db=app.get(DatabaseService).database;
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'manual-sales-options@example.test',displayName:'Manual Sales Accountant',password:'secure-password-123',
  })});
  const userId=db.prepare("SELECT id FROM users WHERE email='manual-sales-options@example.test'").get().id;
  grantCompanyRole(db,userId,'role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
  const headers={authorization:`Bearer ${registration.body.accessToken}`};
  const options=await request('/companies/company-1/manual-sales/options',{headers});
  assert.equal(options.response.status,200,JSON.stringify(options.body));
  assert.ok(Array.isArray(options.body.warehouses));
  assert.ok(Array.isArray(options.body.variants));
  assert.equal((await request('/companies/company-1/manual-sales/options')).response.status,401);
});

test('cost center and consolidated reporting APIs require authorization and return report-currency metadata',async()=>{
  const db=app.get(DatabaseService).database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.prepare("UPDATE companies SET functional_currency='USD' WHERE id='company-2'").run();
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'report-api-admin@example.test',displayName:'Report Admin',password:'secure-password-123',
  })});
  const userId=db.prepare("SELECT id FROM users WHERE email='report-api-admin@example.test'").get().id;
  grantCompanyRole(db,userId,'role-admin');
  grantCompanyRole(db,userId,'role-admin','company-2');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1'),(?,'company-2')").run(userId,userId);
  const headers={authorization:`Bearer ${registration.body.accessToken}`};
  const center=await request('/companies/company-1/cost-centers',{method:'POST',headers,body:JSON.stringify({
    code:'API-BR',nameAr:'فرع API',nameEn:'API Branch',centerType:'branch',
  })});
  assert.equal(center.response.status,201,JSON.stringify(center.body));
  const list=await request('/companies/company-1/cost-centers',{headers});
  assert.ok(list.body.some(item=>item.id===center.body.id));
  const pnl=await request(`/companies/company-1/reports/cost-centers/${center.body.id}/profit-and-loss?from=2026-10-01&to=2026-10-31&reportCurrency=JOD`,{headers});
  assert.equal(pnl.response.status,200,JSON.stringify(pnl.body));
  assert.equal(pnl.body.reportCurrency,'JOD');
  const consolidated=await request('/reports/consolidated/profit-and-loss?companies=company-1,company-2&from=2026-10-01&to=2026-10-31&reportCurrency=JOD',{headers});
  assert.equal(consolidated.response.status,200,JSON.stringify(consolidated.body));
  assert.equal(consolidated.body.reportCurrency,'JOD');
  const csv=await request('/reports/consolidated/profit-and-loss/export?companies=company-1,company-2&from=2026-10-01&to=2026-10-31&reportCurrency=JOD',{headers});
  assert.equal(csv.response.status,200,JSON.stringify(csv.body));
  assert.ok(csv.response.headers.get('content-type')?.includes('text/csv'));
  assert.ok(csv.response.headers.get('content-disposition')?.includes('profit-and-loss.csv'));
  assert.ok(csv.body.includes('"code","nameAr","nameEn","accountType","amountMinor"'));
  const denied=await request('/companies/company-1/cost-centers',{method:'POST',body:JSON.stringify({
    code:'DENIED',nameAr:'غير مصرح',nameEn:'Denied',centerType:'branch',
  })});
  assert.equal(denied.response.status,401);
});

test('inventory receipt and adjustment APIs expose scoped immutable movement and audit history',async()=>{
  const db=app.get(DatabaseService).database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('inventory-api-category','inventory-api','مخزون API');
    INSERT INTO products(id,category_id,sku,slug,name_ar,name_en,status) VALUES('inventory-api-product','inventory-api-category','INV-API-P','inventory-api-product','قطعة اختبار','Test stock item','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('inventory-api-variant','inventory-api-product','INV-API-V','Unit');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('inventory-api-variant-2','inventory-api-product','INV-API-V2','Second unit');`);
  const registration=await request('/auth/register',{method:'POST',body:JSON.stringify({
    email:'inventory-audit-manager@example.test',displayName:'Inventory Auditor',password:'secure-password-123',
  })});
  const userId=db.prepare("SELECT id FROM users WHERE email='inventory-audit-manager@example.test'").get().id;
  grantCompanyRole(db,userId,'role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES(?,'company-1')").run(userId);
  const headers={authorization:`Bearer ${registration.body.accessToken}`};
  const variants=await request('/companies/company-1/inventory/variants?q=INV-API-V',{headers});
  assert.equal(variants.response.status,200);assert.equal(variants.body[0].variant_id,'inventory-api-variant');
  const receiptPath='/companies/company-1/warehouses/warehouse-company1-main/inventory/receipts';
  const receiptBody={type:'opening',reference:'Opening count API 01',lines:[
    {variantId:'inventory-api-variant',quantity:3,unitCostMinor:200},
    {variantId:'inventory-api-variant-2',quantity:2,unitCostMinor:500},
  ]};
  const receiptHeaders={...headers,'idempotency-key':'inventory-api-opening-key-001'};
  const receipt=await request(receiptPath,{method:'POST',headers:receiptHeaders,body:JSON.stringify(receiptBody)});
  assert.equal(receipt.response.status,201,JSON.stringify(receipt.body));assert.equal(receipt.body.totalMinor,1600);
  const replay=await request(receiptPath,{method:'POST',headers:receiptHeaders,body:JSON.stringify(receiptBody)});
  assert.equal(replay.response.status,201);assert.equal(replay.body.id,receipt.body.id);
  const increase=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/adjustments/inventory-api-variant',{
    method:'POST',headers:{...headers,'idempotency-key':'inventory-api-adjust-up-001'},
    body:JSON.stringify({direction:'increase',reference:'Count variance plus',quantity:1,unitCostMinor:210}),
  });
  assert.equal(increase.response.status,201,JSON.stringify(increase.body));
  const decrease=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/adjustments/inventory-api-variant',{
    method:'POST',headers:{...headers,'idempotency-key':'inventory-api-adjust-down-01'},
    body:JSON.stringify({direction:'decrease',reference:'Count variance minus',quantity:2}),
  });
  assert.equal(decrease.response.status,201,JSON.stringify(decrease.body));
  const negative=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/adjustments/inventory-api-variant',{
    method:'POST',headers:{...headers,'idempotency-key':'inventory-api-adjust-down-02'},
    body:JSON.stringify({direction:'decrease',reference:'Count too low attempt',quantity:99}),
  });
  assert.equal(negative.response.status,409);
  const movements=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/movements?limit=20',{headers});
  assert.equal(movements.response.status,200);
  const variantMovements=movements.body.filter((row)=>row.variant_id==='inventory-api-variant');
  assert.equal(variantMovements.length,3);
  assert.ok(variantMovements.some((row)=>row.movement_type==='opening'&&row.quantity_delta===3));
  assert.ok(variantMovements.some((row)=>row.movement_type==='adjustment_in'&&row.quantity_delta===1));
  assert.ok(variantMovements.some((row)=>row.movement_type==='adjustment_out'&&row.quantity_delta===-2));
  assert.ok(movements.body.some((row)=>row.variant_id==='inventory-api-variant-2'&&row.receipt_number===receipt.body.receiptNumber));
  const audit=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/audit',{headers});
  assert.equal(audit.response.status,200);
  assert.ok(audit.body.some((row)=>row.action==='inventory.received'&&row.entity_id===receipt.body.id));
  assert.ok(audit.body.some((row)=>row.action==='inventory.adjusted'&&row.entity_id===increase.body.id));
  assert.ok(audit.body.some((row)=>row.action==='inventory.adjusted'&&row.entity_id===decrease.body.id));
  const unauthorized=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/audit');
  assert.equal(unauthorized.response.status,401);
  const customer=await request('/auth/register',{method:'POST',body:JSON.stringify({email:'inventory-audit-customer@example.test',displayName:'Customer',password:'secure-password-123'})});
  const forbidden=await request('/companies/company-1/warehouses/warehouse-company1-main/inventory/audit',{headers:{authorization:`Bearer ${customer.body.accessToken}`}});
  assert.equal(forbidden.response.status,403);
});

test('HTTP bootstrap serves bearer CORS without credentials and enforces the explicit body limit', async () => {
  const corsResponse=await fetch(`${base}/health`,{headers:{origin:'http://localhost:3000'}});
  assert.equal(corsResponse.headers.get('access-control-allow-origin'),'http://localhost:3000');
  assert.equal(corsResponse.headers.get('access-control-allow-credentials'),null);
  const oversized=await fetch(`${base}/auth/register`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({value:'x'.repeat(1024*1024)}),
  });
  assert.equal(oversized.status,413);
});
