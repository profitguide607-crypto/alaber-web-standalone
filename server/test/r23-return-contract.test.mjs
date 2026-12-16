import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {returnPolicySnapshot,returnWindow,RETURN_WINDOW_HOURS} from '../dist/commerce/customer-return-policy.js';
import {customerReturnIntakeMigration} from '../dist/migrations/075_customer_return_intake.js';
import {CustomerReturnService} from '../dist/commerce/customer-return.service.js';
import {CustomerReceiptService} from '../dist/commerce/customer-receipt.service.js';

test('new receipt policy is a separate exact 24-hour window, historical records are not backdated',()=>{
 const p=returnPolicySnapshot('2026-11-10T12:00:00Z');assert.equal(RETURN_WINDOW_HOURS,24);
 assert.equal(p.deadline_at,'2026-11-11T12:00:00.000Z');
 assert.equal(returnWindow(p,p.deadline_at).allowed,true);
 assert.equal(returnWindow(p,'2026-11-11T12:00:00.001Z').allowed,false);
 assert.equal(returnWindow(p,'2026-11-10T11:59:59Z').allowed,false);
 assert.deepEqual(returnWindow(undefined,'2026-11-10T12:00:00Z'),{allowed:true,manual_policy_review:true});
 assert.equal(returnWindow({...p,deadline_at:'not-a-date'},p.received_at).allowed,false);
 assert.throws(()=>returnPolicySnapshot('not-a-date'));
});
test('return intake schema installs with immutable requests/decisions/policies without any commercial rows',()=>{
 const db=new DatabaseSync(':memory:');try{
  // Schema-only dependencies: never create an invoice, order, journal or receipt.
  db.exec('CREATE TABLE users(id TEXT PRIMARY KEY);CREATE TABLE companies(id TEXT PRIMARY KEY);CREATE TABLE guest_sessions(id TEXT PRIMARY KEY);CREATE TABLE orders(id TEXT PRIMARY KEY,company_id TEXT,user_id TEXT,guest_session_id TEXT,status TEXT);CREATE TABLE customer_order_receipts(order_id TEXT,company_id TEXT);CREATE TABLE sales_invoices(id TEXT,order_id TEXT,company_id TEXT);CREATE TABLE sales_returns(id TEXT PRIMARY KEY,invoice_id TEXT,company_id TEXT);');
  db.exec(customerReturnIntakeMigration);
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger' AND name LIKE 'return_%'").get().n,8);
  assert.equal(db.prepare('SELECT count(*) n FROM orders').get().n,0);
  assert.equal(db.prepare('SELECT count(*) n FROM sales_invoices').get().n,0);
 }finally{db.close();}
});
test('staff cannot confirm receipt for the customer merely by possessing orders:write',()=>{
 let permissionCalled=false,written=false;
 const db={prepare(sql){return{get(){return {user_id:'customer',company_id:'a',status:'active'}},run(){written=true;throw Error('No writes allowed')}}}};
 const service=new CustomerReceiptService({database:db},{assertCompanyPermission(){permissionCalled=true;}});
 assert.throws(()=>service.confirmUser('manager','opaque-order',{mode:'paid'}));
 assert.equal(permissionCalled,false);assert.equal(written,false);
});
test('return intake does not leak another account order or accept an unverified guest header',()=>{
 let writes=0;
 const db={prepare(sql){return {get(){if(sql.includes('FROM orders'))return {id:'opaque-order',company_id:'a',user_id:'owner',guest_session_id:null,status:'delivered'};return undefined},run(){writes++;throw Error('Unexpected write')}}}};
 const service=new CustomerReturnService({database:db},{assertCompanyPermission(){throw Error('denied')}});
 assert.throws(()=>service.submitUser('intruder','opaque-order','طلب مراجعة'));
 assert.throws(()=>service.submitGuest('not-a-verified-session-token','opaque-order','طلب مراجعة'));
 assert.throws(()=>service.listUser('intruder','opaque-order'));
 assert.equal(writes,0);
});
test('a review without permission cannot create a decision or manufacture a refund document',()=>{
 let written=false;
 const service=new CustomerReturnService({database:{prepare(){written=true;throw Error('Unexpected database use')}}},{assertCompanyPermission(){throw Error('permission denied')}});
 assert.throws(()=>service.review('u','a','id',{state:'fulfilled',note:'مراجعة',expectedRevision:0,salesReturnId:'fake'}));assert.equal(written,false);
});
