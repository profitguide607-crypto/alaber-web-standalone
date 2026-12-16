import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { CatalogService } from '../dist/catalog/catalog.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { InventoryService } from '../dist/accounting/inventory.service.js';
import { CatalogAdminService } from '../dist/catalog/catalog-admin.service.js';
import { CatalogImageService } from '../dist/catalog/catalog-image.service.js';
import { CatalogUploadService } from '../dist/catalog/catalog-upload.service.js';

const stores = [];
function fixture() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  const db = store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id IN ('company-1','company-2')").run();
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('manager','mgr@example.test','hash','Manager','active')`).run();
  grantCompanyRole(db,'manager','role-inventory-manager');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('manager','company-1')").run();
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('admin','admin@example.test','hash','Admin','active')`).run();
  grantCompanyRole(db,'admin','role-admin');
  grantCompanyRole(db,'admin','role-admin','company-2');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('admin','company-1')").run();
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('admin','company-2')").run();
  db.exec(`INSERT INTO categories(id,slug,name_ar) VALUES('cat','care','العناية');
    INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('pl','retail','Retail','JOD',1);
    INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES
      ('p1','cat','S-1','serum','مصل الترطيب','active'),
      ('p2','cat','S-2','draft','مسودة','draft');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v1','p1','S-1-A','الحجم 30 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v1',1250);
    `);
  new InventoryService(store,new AccountingService(store)).receive('manager','company-1','warehouse-company1-main',
    {type:'opening',reference:'catalog test opening',idempotencyKey:'catalog-opening-00001',lines:[{variantId:'v1',quantity:5,unitCostMinor:500}]});
  const accounting=new AccountingService(store);
  return {catalog:new CatalogService(store),store,admin:new CatalogAdminService(store,accounting)};
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

test('lists only published products and applies bound search and category filters', () => {
  const {catalog} = fixture();
  assert.equal(catalog.products({ q: 'مصل', category: 'care', limit: 30, offset: 0 }).items.length, 1);
  assert.equal(catalog.products({ q: "%' OR 1=1 --", limit: 30, offset: 0 }).items.length, 0);
  assert.equal(catalog.products({ limit: 30, offset: 0 }).items.length, 1);
});

test('sorts catalog results deterministically and filters stock before pagination', () => {
  const {catalog,store}=fixture();
  store.database.exec(`UPDATE products SET created_at='2024-01-01T00:00:00.000Z' WHERE id='p1';
    INSERT INTO products(id,category_id,sku,slug,name_ar,name_en,status,created_at) VALUES
      ('p3','cat','S-3','unstocked','ألف منتج','Alpha item','active','2025-01-01T00:00:00.000Z');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('v3','p3','S-3-A','الحجم 10 مل');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','v3',500);`);
  assert.deepEqual(catalog.products({limit:30,offset:0}).items.map((item)=>item.id),['p3','p1']);
  assert.deepEqual(catalog.products({sort:'price_asc',limit:30,offset:0}).items.map((item)=>item.id),['p3','p1']);
  assert.deepEqual(catalog.products({sort:'price_desc',limit:30,offset:0}).items.map((item)=>item.id),['p1','p3']);
  assert.deepEqual(catalog.products({sort:'name',limit:30,offset:0}).items.map((item)=>item.id),['p3','p1']);
  assert.deepEqual(catalog.products({inStockOnly:true,limit:1,offset:0}).items.map((item)=>item.id),['p1']);
  assert.throws(()=>catalog.products({limit:0,offset:0}),{status:400});
  assert.throws(()=>catalog.products({limit:30,offset:Number.MAX_SAFE_INTEGER+1}),{status:400});
});

test('lists only active public brands as slug and name', () => {
  const {catalog,store}=fixture();
  store.database.exec(`INSERT INTO brands(id,slug,name,is_active) VALUES
    ('brand-active','alaber-brand','Company 1 Brand',1),('brand-inactive','inactive-brand','Inactive Brand',0)`);
  assert.deepEqual(catalog.brands().map((brand)=>({slug:brand.slug,name:brand.name})),[{slug:'alaber-brand',name:'Company 1 Brand'}]);
});

test('returns detail with variant price, images, and availability', () => {
  const {catalog} = fixture();
  const product = catalog.product('serum');
  assert.equal(product.variants[0].price_minor, 1250);
  assert.equal(product.variants[0].in_stock, 1);
  assert.deepEqual(product.images, []);
  assert.equal(catalog.product('serum',{companyId:'company-2'}).variants[0].in_stock,0);
  assert.equal(catalog.products({companyId:'company-2',limit:30,offset:0}).items[0].in_stock,0);
  assert.throws(()=>catalog.products({warehouseId:'warehouse-company1-main',limit:30,offset:0}),{status:400});
  assert.throws(() => catalog.product('absent'), { status: 404 });
});

test('sets bundle recipes through the privileged service and computes stock from components',()=>{
  const {catalog,store,admin}=fixture();
  store.database.exec(`INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('bundle-product','cat','B-1','bundle','مجموعة','active');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('bundle-v','bundle-product','B-1-1','حزمة');
    INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('pl','bundle-v',2000);`);
  const result=admin.setComposition('admin','company-1','bundle-v','bundle',[{componentVariantId:'v1',quantity:2}]);
  assert.equal(result.itemKind,'bundle');assert.equal(result.components[0].quantity,2);
  const variant=catalog.product('bundle').variants[0];
  assert.equal(variant.in_stock,1);assert.equal(variant.item_kind,'bundle');
  assert.throws(()=>admin.setComposition('manager','company-1','bundle-v','bundle',[{componentVariantId:'v1',quantity:2}]),{status:403});
  assert.throws(()=>admin.setComposition('admin','company-1','bundle-v','bundle',[{componentVariantId:'bundle-v',quantity:1}]),{status:400});
});

test('creates draft products, keeps them unpublished until reviewed, and preserves isolated company price histories',()=>{
  const {catalog,store,admin}=fixture();
  const category=admin.createCategory('admin','company-1',{slug:'professional-care',nameAr:'عناية احترافية',nameEn:'Professional care'});
  const product=admin.createProduct('admin','company-1',{categoryId:category.id,sku:'PRO-1',slug:'professional-serum',nameAr:'مصل احترافي',
    variants:[{sku:'PRO-1-30',name:'30 ml',priceMinor:3500,itemKind:'service',barcode:'6281234567890',
      qrCode:'https://qr.example.test/PRO-1-30',manufactureDate:'2026-10-01',expiryDate:'2028-10-01'}]});
  assert.equal(product.status,'draft');assert.equal(catalog.products({limit:30,offset:0}).items.length,1);
  const identifiers={...store.database.prepare('SELECT barcode,qr_code,manufacture_date,expiry_date FROM product_variants WHERE id=?').get(product.variants[0].id)};
  assert.deepEqual(identifiers,{barcode:'6281234567890',qr_code:'https://qr.example.test/PRO-1-30',manufacture_date:'2026-10-01',expiry_date:'2028-10-01'});
  assert.throws(()=>admin.publishProduct('admin','company-1',product.id),{status:409});
  admin.setPrice('admin','company-2',product.variants[0].id,4200);
  admin.publishProduct('admin','company-1',product.id);
  assert.equal(catalog.product('professional-serum',{companyId:'company-1'}).variants[0].price_minor,3500);
  assert.equal(catalog.product('professional-serum',{companyId:'company-2'}).variants[0].price_minor,4200);
  admin.setPrice('admin','company-1',product.variants[0].id,4000);
  assert.equal(catalog.product('professional-serum',{companyId:'company-1'}).variants[0].price_minor,4000);
  assert.equal(catalog.product('professional-serum',{companyId:'company-2'}).variants[0].price_minor,4200);
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM company_product_prices WHERE company_id=? AND variant_id=?').get('company-1',product.variants[0].id).n,2);
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM company_product_prices WHERE company_id=? AND variant_id=?').get('company-2',product.variants[0].id).n,1);
});

test('creates products without guessed prices and allows a verified price to be added later',()=>{
  const {catalog,store,admin}=fixture();
  const category=admin.createCategory('admin','company-1',{slug:'unpriced-care',nameAr:'منتجات بلا سعر'});
  const product=admin.createProduct('admin','company-1',{categoryId:category.id,sku:'UNPRICED-1',slug:'unpriced-item',nameAr:'منتج بلا سعر',
    variants:[{sku:'UNPRICED-1-A',name:'الحجم الأساسي'}]});
  assert.equal(store.database.prepare('SELECT count(*) AS n FROM company_product_prices WHERE variant_id=?').get(product.variants[0].id).n,0);
  assert.equal(product.variants[0].priceMinor,undefined);
  admin.setPrice('admin','company-1',product.variants[0].id,2750);
  assert.equal(store.database.prepare('SELECT amount_minor FROM company_product_prices WHERE variant_id=?').get(product.variants[0].id).amount_minor,2750);
  assert.equal(admin.listProducts('admin','company-1','unpriced-item').items[0].amount_minor,2750);
});

test('lists products for authorized catalog managers and audits metadata edits',()=>{
  const {store,admin}=fixture();
  assert.throws(()=>admin.listProducts('manager','company-1'),{status:403});
  assert.equal(admin.listProducts('admin','company-1','S-1').items.length,1);
  assert.equal(admin.listProducts('admin','company-1','%').items.length,0);
  assert.throws(()=>admin.updateProduct('manager','company-1','p1',{nameAr:'اسم جديد'}),{status:403});
  assert.throws(()=>admin.updateProduct('admin','company-1','p1',{slug:'draft'}),{status:409});
  assert.throws(()=>admin.updateProduct('admin','company-1','p1',{categoryId:'missing'}),{status:404});
  const result=admin.updateProduct('admin','company-1','p1',{
    nameAr:'مصل جديد',nameEn:'New serum',descriptionAr:'وصف محدث',
  });
  assert.deepEqual(result.updatedFields.sort(),['descriptionAr','nameAr','nameEn'].sort());
  assert.equal(admin.listProducts('admin','company-1','New serum').items[0].name_ar,'مصل جديد');
  assert.equal(store.database.prepare("SELECT count(*) AS n FROM audit_log WHERE action='catalog.product_updated' AND entity_id='p1'").get().n,1);
});

test('manages product images with metadata, primary ordering, and scoped authorization',()=>{
  const {store,admin}=fixture();
  const images=new CatalogImageService(store,new AccountingService(store));
  const first=images.create('admin','company-1','p1',{url:'https://cdn.example.test/p1.webp',altText:'المنتج',mimeType:'image/webp',byteSize:1200,width:800,height:800,isPrimary:true});
  const second=images.create('admin','company-1','p1',{url:'https://cdn.example.test/p1-2.webp',sortOrder:1});
  assert.equal(images.list('admin','company-1','p1')[0].id,first.id);
  assert.equal(images.update('admin','company-1','p1',second.id,{isPrimary:true}).is_primary,1);
  assert.equal(images.list('admin','company-1','p1')[0].id,second.id);
  assert.throws(()=>images.create('admin','company-1','p1',{url:'http://insecure.test/a.jpg'}),{status:400});
  assert.throws(()=>images.list('manager','company-2','p1'),{status:403});
  assert.deepEqual(images.remove('admin','company-1','p1',first.id).removed,true);
});

test('accepts a bounded local image data URL for offline sync replay',()=>{
  const {store}=fixture();
  const images=new CatalogImageService(store,new AccountingService(store));
  const image=images.create('admin','company-1','p1',{
    url:'data:image/jpeg;base64,AAECAwQ=',mimeType:'image/jpeg',byteSize:5,
  });
  assert.match(image.url,/^data:image\/jpeg;base64,/);
});

test('accepts bundled product images and rejects unsafe asset paths',()=>{
  const {store}=fixture();
  const images=new CatalogImageService(store,new AccountingService(store));
  const image=images.create('admin','company-1','p1',{
    url:'assets/products/alaber-01.jpg',altText:'منتج الشركة 1',isPrimary:true,
  });
  assert.equal(image.url,'assets/products/alaber-01.jpg');
  assert.throws(()=>images.create('admin','company-1','p1',{
    url:'assets/products/../../secret.jpg',
  }),{status:400});
});

test('creates a bounded direct-upload session only when media storage is configured',()=>{
  const {store}=fixture();
  const uploads=new CatalogUploadService(store,new AccountingService(store));
  const previousUpload=process.env.MEDIA_UPLOAD_BASE_URL;
  const previousPublic=process.env.MEDIA_PUBLIC_BASE_URL;
  delete process.env.MEDIA_UPLOAD_BASE_URL;delete process.env.MEDIA_PUBLIC_BASE_URL;
  assert.throws(()=>uploads.create('admin','company-1','p1',{fileName:'hero.webp',mimeType:'image/webp',byteSize:1200}),{status:409});
  process.env.MEDIA_UPLOAD_BASE_URL='https://upload.example.test';process.env.MEDIA_PUBLIC_BASE_URL='https://cdn.example.test';
  const session=uploads.create('admin','company-1','p1',{fileName:'hero.webp',mimeType:'image/webp',byteSize:1200});
  assert.equal(session.method,'PUT');assert.match(session.storageKey,/^catalog\/company-1\/p1\//);assert.match(session.uploadUrl,/hero.webp$/);
  assert.throws(()=>uploads.create('admin','company-1','p1',{fileName:'large.webp',mimeType:'image/webp',byteSize:25_000_001}),{status:409});
  if(previousUpload===undefined) delete process.env.MEDIA_UPLOAD_BASE_URL; else process.env.MEDIA_UPLOAD_BASE_URL=previousUpload;
  if(previousPublic===undefined) delete process.env.MEDIA_PUBLIC_BASE_URL; else process.env.MEDIA_PUBLIC_BASE_URL=previousPublic;
});
