import assert from 'node:assert/strict';
import { grantCompanyRole } from './company-role-fixtures.mjs';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { CostCenterService } from '../dist/accounting/cost-centers.service.js';
import { CurrencyService } from '../dist/accounting/currency.service.js';
import { FinancialReportingService } from '../dist/accounting/financial-reporting.service.js';

const stores=[];
function fixture(){
  const store=new DatabaseService(':memory:');stores.push(store);const db=store.database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.prepare("UPDATE companies SET functional_currency='USD' WHERE id='company-2'").run();
  db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES('report-admin','admin@example.test','hash','Admin','active'),('report-user','user@example.test','hash','User','active')").run();
  grantCompanyRole(db,'report-admin','role-admin');
  grantCompanyRole(db,'report-admin','role-admin','company-2');
  grantCompanyRole(db,'report-user','role-accountant');
  db.prepare("INSERT OR IGNORE INTO user_company_access(user_id,company_id) VALUES('report-admin','company-1'),('report-admin','company-2'),('report-user','company-1')").run();
  const currency=new CurrencyService(store),centers=new CostCenterService(store),accounting=new AccountingService(store,currency,centers);
  const reports=new FinancialReportingService(store,accounting,currency,centers);
  return {store,db,currency,centers,accounting,reports};
}
function account(db,company,key){return db.prepare('SELECT id FROM accounts WHERE company_id=? AND system_key=?').get(company,key).id;}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});

test('consolidates posted journals into a report currency using historical rational rates and preserves balance',()=>{
  const {db,currency,centers,accounting,reports}=fixture();
  const branchA=centers.create('report-admin','company-1',{code:'BR-A',nameAr:'فرع عمان',nameEn:'Amman Branch',centerType:'branch'});
  const branchB=centers.create('report-admin','company-2',{code:'BR-B',nameAr:'فرع إربد',nameEn:'Irbid Branch',centerType:'branch'});
  currency.setRate('report-admin','company-2',{currency:'JOD',numerator:141,denominator:100,validFrom:'2026-10-01T00:00:00.000Z'});
  const date='2026-10-12T10:00:00.000Z';
  accounting.postEntryInTransaction('company-1','report-admin',{currency:'JOD',occurredAt:date,description:'Sale A',lines:[
    {accountId:account(db,'company-1','cash'),debitMinor:10000,costCenterId:branchA.id},
    {accountId:account(db,'company-1','sales'),creditMinor:10000,costCenterId:branchA.id},
  ]});
  accounting.postEntryInTransaction('company-1','report-admin',{currency:'JOD',occurredAt:date,description:'Cost A',lines:[
    {accountId:account(db,'company-1','cogs'),debitMinor:4000,costCenterId:branchA.id},
    {accountId:account(db,'company-1','cash'),creditMinor:4000,costCenterId:branchA.id},
  ]});
  accounting.postEntryInTransaction('company-2','report-admin',{currency:'USD',occurredAt:date,description:'Sale B',lines:[
    {accountId:account(db,'company-2','cash'),debitMinor:14100,costCenterId:branchB.id},
    {accountId:account(db,'company-2','sales'),creditMinor:14100,costCenterId:branchB.id},
  ]});
  const trial=reports.trialBalance('report-admin',['company-1','company-2'],'2026-10-01','2026-10-31','JOD');
  assert.equal(trial.totals.debitMinor,trial.totals.creditMinor);
  assert.equal(trial.totals.balanced,true);
  assert.equal(trial.totals.debitMinor,114000);
  const pnl=reports.profitAndLoss('report-admin',['company-1','company-2'],'2026-10-01','2026-10-31','JOD');
  assert.equal(pnl.totals.revenueMinor,110000);
  assert.equal(pnl.totals.expenseMinor,4000);
  assert.equal(pnl.totals.netIncomeMinor,106000);
  assert.ok(pnl.exchangeRates.some(rate=>rate.companyId==='company-2'&&rate.currency==='JOD'));
  assert.equal(reports.profitAndLoss('report-admin',['company-1'],'2026-10-01','2026-10-31','JOD',branchA.id).totals.netIncomeMinor,6000);
  assert.throws(()=>reports.profitAndLoss('report-admin',['company-1'],'2026-10-01','2026-10-31','JOD','not-a-center'),{status:404});
});

test('enforces hierarchical cost-center scope and propagates branch assignment to generated journal lines',()=>{
  const {db,centers,accounting,reports}=fixture();
  const root=centers.create('report-admin','company-1',{code:'AREA',nameAr:'منطقة الوسط',nameEn:'Central Area',centerType:'branch'});
  const child=centers.create('report-admin','company-1',{code:'STORE',nameAr:'المتجر المركزي',nameEn:'Central Store',centerType:'department',parentId:root.id});
  const outside=centers.create('report-admin','company-1',{code:'OTHER',nameAr:'فرع آخر',nameEn:'Other Branch',centerType:'branch'});
  centers.grantAccess('report-admin','company-1',root.id,'report-user');
  assert.ok(centers.scopeFor('report-user','company-1').includes(child.id));
  assert.throws(()=>centers.assertLinesAllowed('report-user','company-1',[{costCenterId:outside.id}]),{status:403});
  assert.throws(()=>centers.assertLinesAllowed('report-user','company-1',[{}]),{status:403});
  assert.throws(()=>reports.profitAndLoss('report-user',['company-1'],'2026-10-01','2026-10-31','JOD',outside.id),{status:403});
  assert.throws(()=>centers.create('report-user','company-1',{code:'BAD',nameAr:'مركز',nameEn:'Center',centerType:'branch'}),{status:403});
  db.prepare("UPDATE warehouses SET cost_center_id=? WHERE id='warehouse-company1-main'").run(root.id);
  assert.equal(db.prepare("SELECT cost_center_id FROM warehouses WHERE id='warehouse-company1-main'").get().cost_center_id,root.id);
  const entry=accounting.postEntryInTransaction('company-1','report-admin',{currency:'JOD',occurredAt:'2026-10-12T10:00:00.000Z',description:'Tagged journal',lines:[
    {accountId:account(db,'company-1','cash'),debitMinor:500,costCenterId:child.id},
    {accountId:account(db,'company-1','sales'),creditMinor:500,costCenterId:child.id},
  ]});
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_lines WHERE journal_entry_id=? AND cost_center_id=?').get(entry.id,child.id).n,2);
  const reversed=accounting.reverseEntryInTransaction('report-admin','company-1',entry.id,'Correction for test');
  assert.equal(db.prepare('SELECT count(*) AS n FROM journal_lines WHERE journal_entry_id=? AND cost_center_id=?').get(reversed.id,child.id).n,2);
});
