import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { CurrencyService } from '../dist/accounting/currency.service.js';

const stores=[];
function fixture(){
  const store=new DatabaseService(':memory:');stores.push(store);
  const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('fx-admin','fx@example.test','hash','FX Admin','active')").run();
  grantCompanyRole(db,'fx-admin','role-admin');
  grantCompanyRole(db,'fx-admin','role-admin','company-2');
  return {store,db,currency:new CurrencyService(store)};
}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});

test('registers Yemeni Riyal as the two-decimal local default',()=>{
  const {currency}=fixture();
  const yer=currency.currencies().find(item=>item.code==='YER');
  assert.ok(yer);
  assert.equal(yer.minor_unit,2);
  assert.equal(yer.name_ar,'ريال يمني');
});

test('converts minor units exactly in both directions with historical rational rates',()=>{
  const {currency}=fixture();
  currency.setRate('fx-admin','company-1',{currency:'USD',numerator:71,denominator:100,validFrom:'2026-10-01T00:00:00.000Z'});
  currency.setRate('fx-admin','company-1',{currency:'USD',numerator:7,denominator:10,validFrom:'2026-10-02T00:00:00.000Z'});
  const oldQuote=currency.convert('company-1','USD','JOD',100,'2026-10-01T12:00:00.000Z');
  assert.equal(oldQuote.toAmountMinor,710);
  assert.equal(oldQuote.rateNumerator,71);assert.equal(oldQuote.rateDenominator,10);
  const current=currency.convert('company-1','JOD','USD',700,'2026-10-03T00:00:00.000Z');
  assert.equal(current.toAmountMinor,100);
  assert.equal(current.sourceRate.numerator,1);
  assert.equal(current.targetRate.numerator,7);
  assert.ok(currency.available('fx-admin','company-1').some(item=>item.code==='USD'));
});

test('rounds half up, requires a rate at the requested time, and freezes rate history',()=>{
  const {store,currency}=fixture();
  assert.throws(()=>currency.convert('company-1','USD','JOD',100,'2026-10-01T00:00:00.000Z'),{status:409});
  currency.setRate('fx-admin','company-1',{currency:'USD',numerator:1,denominator:20,validFrom:'2026-10-01T00:00:00.000Z'});
  assert.equal(currency.convert('company-1','USD','JOD',1,'2026-10-02T00:00:00.000Z').toAmountMinor,1);
  assert.throws(()=>store.database.prepare(`UPDATE company_exchange_rates SET rate_numerator=2 WHERE company_id='company-1'`).run());
  assert.throws(()=>store.database.prepare(`DELETE FROM company_exchange_rates WHERE company_id='company-1'`).run());
  assert.throws(()=>currency.setRate('fx-admin','company-1',{currency:'JOD',numerator:1,denominator:1}),{status:400});
  assert.throws(()=>currency.registerCurrency('fx-admin',{code:'ZZZ',nameAr:'عملة غير معروفة',nameEn:'Unknown',minorUnit:2}),{status:400});
});

test('restricts exchange-rate management to an authorized company administrator',()=>{
  const {store,currency}=fixture();
  store.database.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('reader','reader@example.test','hash','Reader','active')").run();
  grantCompanyRole(store.database,'reader','role-customer');
  assert.throws(()=>currency.setRate('reader','company-1',{currency:'USD',numerator:1,denominator:1}),{status:403});
});

test('currency listings and quotes require an active company member with accounting:read',()=>{
  const {store,currency}=fixture();
  const db=store.database;
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('outsider','outsider@example.test','hash','Outsider','active')").run();
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('reader','reader@example.test','hash','Reader','active')").run();
  grantCompanyRole(db,'reader','role-customer');

  assert.throws(()=>currency.available(undefined,'company-1'),{status:403});
  assert.throws(()=>currency.quote(undefined,'company-1','JOD','JOD',100),{status:403});
  assert.throws(()=>currency.available('outsider','company-1'),{status:403});
  assert.throws(()=>currency.quote('outsider','company-1','JOD','JOD',100),{status:403});
  assert.throws(()=>currency.available('reader','company-1'),{status:403});
  assert.throws(()=>currency.quote('reader','company-1','JOD','JOD',100),{status:403});

  assert.ok(currency.available('fx-admin','company-1').some(item=>item.code==='JOD'));
  assert.equal(currency.quote('fx-admin','company-1','JOD','JOD',100).toAmountMinor,100);
});
