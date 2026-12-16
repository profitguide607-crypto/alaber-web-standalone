import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { CurrencyService } from '../dist/accounting/currency.service.js';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateCurrencyNamesDto } from '../dist/accounting/currency.dto.js';

// Authorization/catalog/audit metadata only, not an application workspace or
// financial transaction fixture. No real account, invoice, stock or balance.
function fixture(work) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE currencies(code TEXT PRIMARY KEY,name_ar TEXT,name_en TEXT,minor_unit INTEGER,is_active INTEGER DEFAULT 1);
    CREATE TABLE companies(id TEXT,is_active INTEGER);
    CREATE TABLE users(id TEXT,status TEXT);
    CREATE TABLE user_company_access(user_id TEXT,company_id TEXT);
    CREATE TABLE user_company_roles(user_id TEXT,company_id TEXT,role_id TEXT);
    CREATE TABLE role_permissions(role_id TEXT,permission_id TEXT);
    CREATE TABLE permissions(id TEXT,code TEXT);
    CREATE TABLE audit_log(id TEXT,actor_user_id TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT);
    INSERT INTO currencies VALUES('JOD','دينار أردني','Jordanian Dinar',3,1);
    INSERT INTO companies VALUES('one',1),('two',1);
    INSERT INTO users VALUES('owner','active'),('employee','active'),('blocked','disabled');
    INSERT INTO permissions VALUES('manage','users:manage');
    INSERT INTO role_permissions VALUES('admin','manage');
    INSERT INTO user_company_access VALUES('owner','one'),('owner','two'),('employee','one'),('blocked','one'),('blocked','two');
    INSERT INTO user_company_roles VALUES('owner','one','admin'),('owner','two','admin'),('employee','one','admin'),('blocked','one','admin'),('blocked','two','admin');`);
  try { return work({ db, service: new CurrencyService({ database: db }) }); } finally { db.close(); }
}

test('metadata rename preserves currency code and historical precision with audited before/after', () => fixture(({ db, service }) => {
  const result = service.updateCurrencyNames('owner', 'JOD', { nameAr:'دينار أردني معتمد',nameEn:'Jordanian Dinar approved' });
  assert.equal(result.code,'JOD'); assert.equal(result.minor_unit,3);
  assert.equal(db.prepare('SELECT count(*) n FROM currencies').get().n,1);
  const audit = JSON.parse(db.prepare('SELECT metadata_json FROM audit_log').get().metadata_json);
  assert.equal(audit.before.minor_unit,3); assert.equal(audit.after.minor_unit,3);
  assert.equal(audit.precisionUnchanged,true);
}));

test('global metadata changes reject partial-company managers and inactive users', () => fixture(({ db, service }) => {
  for (const actor of ['employee','blocked','unknown']) {
    assert.throws(() => service.updateCurrencyNames(actor,'JOD',{nameAr:'اسم مرفوض',nameEn:'Not allowed'}),e=>e.getStatus()===403);
  }
  assert.equal(db.prepare('SELECT count(*) n FROM audit_log').get().n,0);
  assert.equal(db.prepare("SELECT name_en FROM currencies WHERE code='JOD'").get().name_en,'Jordanian Dinar');
}));

test('control characters and SQL-shaped codes never change registered definitions', () => fixture(({ db, service }) => {
  assert.throws(() => service.updateCurrencyNames('owner',"JOD' OR '1'='1",{nameAr:'اسم عملة',nameEn:'Currency'}),e=>e.getStatus()===404);
  assert.throws(() => service.updateCurrencyNames('owner','JOD',{nameAr:'اسم\u0000عملة',nameEn:'Currency'}),e=>e.getStatus()===400);
  assert.equal(db.prepare('SELECT count(*) n FROM currencies').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM audit_log').get().n,0);
}));

test('name-only DTO rejects precision/identity fields when tested with strict validation', async () => {
  const dto = plainToInstance(UpdateCurrencyNamesDto,{nameAr:'اسم عملة',nameEn:'Currency',minorUnit:0,code:'USD'});
  const errors = await validate(dto,{whitelist:true,forbidNonWhitelisted:true});
  assert.deepEqual(new Set(errors.map(e=>e.property)),new Set(['minorUnit','code']));
});
