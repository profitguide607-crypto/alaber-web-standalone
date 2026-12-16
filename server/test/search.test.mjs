import assert from 'node:assert/strict';
import { test, afterEach } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { SearchService } from '../dist/search/search.service.js';
import { SearchQuery, normalize } from '../dist/search/search-query.js';
import { SEARCH_SPECS } from '../dist/search/search-registry.js';
import { grantCompanyRole } from './company-role-fixtures.mjs';
const stores=[];
function fixture() {
  const store=new DatabaseService(':memory:');stores.push(store);
  const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='YER' WHERE id IN ('company-1','company-2')").run();
  db.exec(`INSERT INTO users(id,email,password_hash,display_name,status) VALUES('search-admin','search@test.invalid','h','Admin','active');
    INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('search-admin','company-1');
    INSERT INTO categories(id,slug,name_ar) VALUES('scat','search-cat','العناية');
    INSERT INTO products(id,category_id,sku,slug,name_ar,status,created_at) VALUES
    ('sp','scat','ABC-12','sp','مُستَحضر أحمد','active','2026-11-01T23:59:59Z'),
    ('draft-search','scat','DRAFT','ds','سر مخفي','draft','2026-11-01T00:00:00Z');
    INSERT INTO product_variants(id,product_id,sku,name) VALUES('sv','sp','ABC-12-A','حجم 1'),('dv','draft-search','DRAFT-A','حجم 1');
    INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from)
    VALUES('company-1','sv','YER',1000,'2026-01-01'),('company-1','dv','YER',1000,'2026-01-01');`);
  grantCompanyRole(db,'search-admin','role-admin','company-1');
  return {store,db,search:new SearchService(store,new AccountingService(store))};
}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});
function query(extra={}) {return Object.assign(new SearchQuery(),extra);}
test('all static adapters reference real existing columns and date fields',()=>{
  const {db,search}=fixture();
  for(const spec of SEARCH_SPECS) {
    const cols=db.prepare(`PRAGMA table_info(${spec.table})`).all().map(r=>r.name);
    for(const f of ['id',...spec.fields,...(spec.date==='NULL'?[]:[spec.date.replace(/^ms:/,'')])]) assert.ok(cols.includes(f),`${spec.topic}: missing ${f}`);
    assert.doesNotThrow(()=>search.search('search-admin','company-1',query(),spec.topic));
  }
});
test('normalizes Arabic and Persian digits and Arabic diacritics',()=>{
 assert.equal(normalize('أَحْمَد ٧٧٨۲۲'),'احمد 77822');
 const {search}=fixture();
 const page=search.search('search-admin','company-1',query({q:'احمد'}),'products');
 assert.equal(page.total,1);assert.equal(page.items[0].id,'sp');
 assert.equal(page.items[0].values.password_hash,undefined);
});
test('denies other company, rejects unknown topic and SQL injection/wildcards',()=>{
 const {search}=fixture();
 assert.throws(()=>search.search('search-admin','company-2',query(),'products'),{status:403});
 assert.throws(()=>search.search('search-admin','company-1',query(),'users'),{status:400});
 for(const q of ["%' OR 1=1 --",'%','_']) assert.equal(search.search('search-admin','company-1',query({q}),'products').total,0);
});
test('dates inclusive, category before pagination, invalid dates and limits rejected',()=>{
 const {search}=fixture();
 assert.equal(search.search('search-admin','company-1',query({q:'احمد',from:'2026-11-01',to:'2026-11-01',category:'scat'}),'products').total,1);
 assert.equal(search.search('search-admin','company-1',query({to:'2026-10-31'}),'products').total,0);
 assert.equal(search.search('search-admin','company-1',query({category:'no'}),'products').total,0);
 for(const input of [{from:'2026-02-30'},{to:'2026-10-01',from:'2026-11-01'},{limit:0},{offset:10001},{q:'x'.repeat(121)}])
   assert.throws(()=>search.search('search-admin','company-1',query(input),'products'),{status:400});
});
test('public store only published scoped products, no account or customer endpoints',()=>{
 const {search}=fixture();
 const result=search.publicProducts('company-1',query());
 assert.equal(result.total,1);assert.equal(result.items[0].id,'sp');
 assert.equal(search.publicProducts('company-2',query()).total,0);
 assert.throws(()=>search.publicProducts('missing',query()),{status:404});
 assert.equal(search.publicCompany('company-1').password_hash,undefined);
});
test('global search respects per-domain permissions and deterministic page',()=>{
 const {search}=fixture();
 const all=search.search('search-admin','company-1',query({limit:100}));
 const page=search.search('search-admin','company-1',query({limit:1,offset:1}));
 assert.equal(page.total,all.total);assert.deepEqual(page.items,all.items.slice(1,2));
 assert.ok(all.items.some(i=>i.id==='draft-search'));
 assert.throws(()=>search.assertStoreProduct('company-2','sp'),{status:404});
 assert.throws(()=>search.assertStoreProduct('company-1','draft-search'),{status:404});
});
