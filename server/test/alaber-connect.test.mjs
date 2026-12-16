import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { createHmac } from 'node:crypto';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { AlaberConnectCryptoService } from '../dist/connect/alaber-connect-crypto.service.js';
import { AlaberConnectService } from '../dist/connect/alaber-connect.service.js';

const stores = [];
const key = Buffer.alloc(32, 7).toString('base64url');
function fixture() { process.env.WHATSAPP_ENCRYPTION_KEY = key; const db = new DatabaseService(':memory:'); stores.push(db); return { db, crypto: new AlaberConnectCryptoService() }; }
function manager(db) {
  db.database.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('connect-admin','connect@example.test','hash','Connect Admin','active')`).run();
  db.database.prepare(`INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('connect-admin','company-1')`).run();
  grantCompanyRole(db.database,'connect-admin','role-admin');
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); for (const key of ['META_APP_SECRET', 'META_VERIFY_TOKEN', 'META_APP_ID', 'META_REDIRECT_URI', 'META_ALLOWED_ORIGIN', 'META_FACEBOOK_LOGIN_BUSINESS_CONFIGURED', 'META_TECH_PROVIDER_APPROVED', 'META_BUSINESS_LOGIN_CONFIG_ID', 'META_GRAPH_API_VERSION', 'ALABER_CONNECT_ENABLED', 'COMPANY1_CONNECT_ENABLED', 'WHATSAPP_ENABLED', 'ASSISTANT_ENABLED', 'LLM_COMPATIBLE_ENDPOINT', 'LLM_ALLOWED_HOSTS', 'LLM_API_KEY', 'LLM_MODEL']) delete process.env[key]; });

test('encrypts/decrypts secrets and rejects a wrong key', () => { const { crypto } = fixture(); const encrypted = crypto.encrypt('token-not-returned'); assert.notEqual(encrypted.ciphertext, 'token-not-returned'); assert.equal(crypto.decrypt(encrypted), 'token-not-returned'); process.env.WHATSAPP_ENCRYPTION_KEY = Buffer.alloc(32, 8).toString('base64url'); assert.throws(() => crypto.decrypt(encrypted)); });
test('rejects missing or weak encryption key', () => { const { crypto } = fixture(); delete process.env.WHATSAPP_ENCRYPTION_KEY; assert.throws(() => crypto.encrypt('x'), /WHATSAPP_ENCRYPTION_KEY/); process.env.WHATSAPP_ENCRYPTION_KEY = 'weak'; assert.throws(() => crypto.encrypt('x'), /32 bytes/); });
test('uses canonical connect tables and isolates company status', () => { const { db, crypto } = fixture(); const service = new AlaberConnectService(db, crypto); assert.throws(() => service.status('guest-user-company1', 'company-2')); db.database.prepare(`INSERT INTO merchants_connect_settings(id,merchant_id,phone_number_id,encrypted_access_token,access_token_nonce,access_token_tag,is_active) VALUES('w','company-1','phone','cipher','nonce','tag',1)`).run(); const row = JSON.stringify(db.database.prepare('SELECT * FROM merchants_connect_settings').get()); assert.equal(row.includes('access-token-secret'), false); assert.equal(db.database.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='assistant_conversations'").get().n, 1); });
test('rejects private SSRF targets before network access', async () => { const { db, crypto } = fixture(); const service = new AlaberConnectService(db, crypto); await assert.rejects(() => service.safePing('https://127.0.0.1/'), /private|local/); await assert.rejects(() => service.safePing('http://example.com'), /HTTPS/); });
test('verifies webhook signature and deduplicates inbound events', async () => { const { db, crypto } = fixture(); const service = new AlaberConnectService(db, crypto); process.env.META_APP_SECRET = 'app-secret'; process.env.ALABER_CONNECT_ENABLED = 'true'; process.env.WHATSAPP_ENABLED = 'true'; db.database.prepare(`INSERT INTO merchants_connect_settings(id,merchant_id,phone_number_id,is_active) VALUES('w','company-1','phone',1)`).run(); const raw = Buffer.from(JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'phone' }, messages: [{ id: 'event-1', from: '9627', type: 'image' }] } }] }] })); const signature = 'sha256=' + createHmac('sha256', 'app-secret').update(raw).digest('hex'); assert.deepEqual(await service.receiveWebhook(signature, raw, JSON.parse(raw)), { received: true, processed: 1, sent: 0 }); assert.deepEqual(await service.receiveWebhook(signature, raw, JSON.parse(raw)), { received: true, processed: 0, sent: 0 }); assert.equal(db.database.prepare('SELECT status FROM assistant_conversations').get().status, 'bot_handling'); await assert.rejects(() => service.receiveWebhook('sha256=bad', raw, {})); });
test('allows only a merchant customer to app chat and ignores body customerId', async () => { const { db, crypto } = fixture(); manager(db); const service = new AlaberConnectService(db, crypto); const customerUser = 'customer-principal'; db.database.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,?, 'active')`).run(customerUser, 'buyer@example.test', 'hash', 'Buyer'); const response = await service.chat(customerUser, { merchantId: 'company-1', customerId: 'customer:user:wrong', message: 'أريد موظفاً' }); assert.deepEqual(response.suggestedActions, ['handoff']); const conversation = db.database.prepare('SELECT customer_id,status,channel FROM assistant_conversations').get(); assert.equal(conversation.customer_id, `customer:user:${customerUser}:company-1`); assert.equal(conversation.status, 'human_needed'); assert.equal(conversation.channel, 'app_chat'); });
test('preserves an existing WhatsApp token when an update sends an empty token', () => { const { db, crypto } = fixture(); manager(db); const encrypted = crypto.encrypt('keep-me'); db.database.prepare(`INSERT INTO merchants_connect_settings(id,merchant_id,phone_number_id,encrypted_access_token,access_token_nonce,access_token_tag,is_active) VALUES('w','company-1','phone',?,?,?,1)`).run(encrypted.ciphertext, encrypted.nonce, encrypted.tag); const service = new AlaberConnectService(db, crypto); service.saveWhatsapp('connect-admin', { merchantId: 'company-1', phoneNumberId: 'phone', accessToken: '' }); const stored = db.database.prepare('SELECT encrypted_access_token FROM merchants_connect_settings WHERE merchant_id=?').get('company-1'); assert.equal(crypto.decrypt({ ciphertext: stored.encrypted_access_token, nonce: encrypted.nonce, tag: encrypted.tag }), 'keep-me'); });
test('accepts array FAQs, supported locales and exposes strict OAuth readiness', () => { const { db, crypto } = fixture(); manager(db); const service = new AlaberConnectService(db, crypto); service.saveKnowledge('connect-admin', { merchantId: 'company-1', faqs: [{ question: 'q', answer: 'a' }], storefrontUrl: 'https://store.example', appDownloadUrl: 'https://app.example', customPrompt: 'Use concise replies' }); let status = service.status('connect-admin', 'company-1'); assert.deepEqual(status.knowledge.faqs, [{ question: 'q', answer: 'a' }]); assert.equal(status.oauthReady, false); Object.assign(process.env, { META_APP_ID: 'id', META_APP_SECRET: 'secret', META_REDIRECT_URI: 'https://api.example/callback', META_ALLOWED_ORIGIN: 'https://app.example', META_FACEBOOK_LOGIN_BUSINESS_CONFIGURED: 'true', META_TECH_PROVIDER_APPROVED: 'true' }); status = service.status('connect-admin', 'company-1'); assert.equal(status.oauthReady, false); process.env.META_BUSINESS_LOGIN_CONFIG_ID = 'config-v4'; status = service.status('connect-admin', 'company-1'); assert.equal(status.oauthReady, true); });
test('returns handoff when assistant credentials or feature are absent', async () => { const { db, crypto } = fixture(); manager(db); const service = new AlaberConnectService(db, crypto); const response = await service.chat('connect-admin', { merchantId: 'company-1', message: 'hello' }); assert.deepEqual(response.suggestedActions, ['handoff']); });

test('LLM endpoint without an exact host allowlist fails closed to human handoff', async () => {
  const { db, crypto } = fixture();
  manager(db);
  Object.assign(process.env, {
    COMPANY1_CONNECT_ENABLED: 'true', ASSISTANT_ENABLED: 'true',
    LLM_COMPATIBLE_ENDPOINT: 'https://api.example.test/v1/chat/completions',
    LLM_API_KEY: 'must-not-be-sent', LLM_MODEL: 'test-model',
  });
  const response = await new AlaberConnectService(db, crypto).chat('connect-admin', {
    merchantId: 'company-1', message: 'hello',
  });
  assert.deepEqual(response.suggestedActions, ['handoff']);
  assert.equal(db.database.prepare('SELECT status FROM assistant_conversations').get().status, 'human_needed');
});

test('returns tenant-scoped product image, current price, variants and available stock', async () => {
  const { db, crypto } = fixture();
  manager(db);
  db.database.prepare("UPDATE companies SET functional_currency='USD' WHERE id='company-1'").run();
  db.database.prepare(`INSERT INTO products(id,sku,slug,name_ar,name_en,description_ar,status)
    VALUES('connect-product','CP-1','connect-product','منتج اختبار','Test item','وصف','active')`).run();
  db.database.prepare(`INSERT INTO product_variants(id,product_id,sku,name,attributes_json)
    VALUES('connect-variant','connect-product','CP-1-M','Medium','{"size":"M"}')`).run();
  db.database.prepare(`INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from)
    VALUES('company-1','connect-variant','USD',1299,'2020-01-01T00:00:00.000Z')`).run();
  db.database.prepare(`INSERT INTO product_images(id,product_id,url,is_primary)
    VALUES('connect-image','connect-product','https://images.example/item.png',1)`).run();
  const warehouse = db.database.prepare("SELECT id FROM warehouses WHERE company_id='company-1' LIMIT 1").get();
  const accounting = new AccountingService(db);
  const inventory = new InventoryService(db, accounting);
  inventory.receive('connect-admin', 'company-1', warehouse.id, {
    type: 'opening', reference: 'Connect test opening',
    lines: [{ variantId: 'connect-variant', quantity: 10, unitCostMinor: 100 }],
    idempotencyKey: 'connect-product-opening-0001',
  });
  const service = new AlaberConnectService(db, crypto);
  const response = await service.chat('connect-admin', {
    merchantId: 'company-1', message: 'Tell me about this item', productId: 'connect-product',
  });
  assert.equal(response.product.id, 'connect-product');
  assert.equal(response.product.priceMinor, 1299);
  assert.equal(response.product.currency, 'USD');
  assert.equal(response.product.availableStock, 10);
  assert.equal(response.product.imageUrl, 'https://images.example/item.png');
  assert.equal(response.product.variants[0].name, 'Medium');
});
