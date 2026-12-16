import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { DatabaseService, MIGRATIONS, MIGRATION_MANIFEST } from '../dist/database.service.js';

const services = [];
function createDatabase() {
  const service = new DatabaseService(':memory:');
  services.push(service);
  return service;
}
afterEach(() => {
  while (services.length) services.pop().onModuleDestroy();
});

test('production server package has no bundled demo catalog seeder', () => {
  const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const scripts = readdirSync(new URL('../scripts/', import.meta.url));
  assert.equal(Object.keys(packageJson.scripts).some((name) => /seed.*demo/i.test(name)), false);
  assert.equal(scripts.some((name) => /seed.*demo/i.test(name)), false);
});

test('applies all owner-approved migrations and safely reruns them', () => {
  const service = createDatabase();
  service.migrate();
  assert.equal(service.health(), true);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM schema_migrations').get().n, MIGRATIONS.length);
  assert.deepEqual(service.database.prepare('SELECT code FROM roles ORDER BY code').all().map(row=>row.code),
    ['accountant','admin','assistant_user','catalog_manager','chat_guest','chat_user','credit_manager','customer','inventory_manager','order_manager']);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM companies').get().n, 2);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM warehouses WHERE is_default=1').get().n, 2);
  assert.equal(service.database.prepare("SELECT count(*) AS n FROM accounts WHERE system_key='sales'").get().n, 2);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM customers WHERE customer_type=\'guest\'').get().n, 2);
  assert.equal(service.database.prepare("SELECT count(*) AS n FROM cost_centers").get().n, 0);
  service.database.prepare(`INSERT INTO users(id,email,password_hash,display_name,status)
    VALUES('new-customer','new@example.test','hash','New Customer','active')`).run();
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM customers WHERE user_id=?').get('new-customer').n, 0);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM user_company_access WHERE user_id=?').get('new-customer').n, 0);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM user_company_roles WHERE user_id=?').get('new-customer').n, 0);
  service.database.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run('new-customer','company-1');
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM customers WHERE user_id=? AND company_id=?').get('new-customer','company-1').n, 1);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM customers WHERE user_id=? AND company_id=?').get('new-customer','company-2').n, 0);
  assert.equal(service.database.prepare('SELECT count(*) AS n FROM accounts WHERE company_id=? AND system_key=?').get('company-1','customer:new-customer').n, 1);
  assert.equal(service.database.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='user_roles'").get().n,0);
});

test('baseline company display data uses neutral numbered labels', () => {
  const db = createDatabase().database;
  const companies = db.prepare(
    'SELECT name_ar,name_en FROM companies ORDER BY rowid',
  ).all();
  assert.deepEqual(companies.map(({ name_ar, name_en }) => ({
    name_ar, name_en,
  })), [
    { name_ar: 'شركة 1', name_en: 'Company 1' },
    { name_ar: 'شركة 2', name_en: 'Company 2' },
  ]);
  assert.deepEqual(db.prepare("SELECT display_name FROM users WHERE status='closed' ORDER BY rowid")
    .all().map(({ display_name }) => display_name), ['زائر الشركة 1', 'زائر الشركة 2']);
});

test('a migration-history gap never reruns destructive catalog price clearing', () => {
  const service = createDatabase();
  const db = service.database;
  db.prepare("INSERT INTO categories(id,slug,name_ar) VALUES('reset-cat','reset-cat','العناية')").run();
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  db.prepare("INSERT INTO products(id,category_id,sku,slug,name_ar,status) VALUES('reset-p','reset-cat','RESET-1','reset-item','منتج','active')").run();
  db.prepare("INSERT INTO product_variants(id,product_id,sku,name) VALUES('reset-v','reset-p','RESET-1-A','الحجم')").run();
  db.prepare("INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('reset-list','reset-retail','Reset retail','JOD',0)").run();
  db.prepare("INSERT INTO product_prices(price_list_id,variant_id,amount_minor) VALUES('reset-list','reset-v',1234)").run();
  db.prepare("INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from) VALUES('company-1','reset-v','JOD',5678,'2025-01-01T00:00:00.000Z')").run();
  db.prepare("DELETE FROM schema_migrations WHERE id='042_clear_catalog_prices'").run();
  assert.throws(() => service.migrate(), /gap or out-of-order/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM product_prices').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM company_product_prices').get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM products WHERE id='reset-p'").get().n, 1);
});

test('enforces role, product and order foreign keys and checks', () => {
  const db = createDatabase().database;
  assert.throws(() => db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES (?,?,?)')
    .run('missing-user','company-1','role-admin'));
  db.prepare(`INSERT INTO users(id,email,password_hash,display_name,status)
    VALUES ('u1','buyer@example.test','hash','Buyer','active')`).run();
  db.prepare(`INSERT INTO categories(id,slug,name_ar) VALUES ('c1','care','العناية')`).run();
  db.prepare(`INSERT INTO products(id,category_id,sku,slug,name_ar,status)
    VALUES ('p1','c1','SKU1','serum','مصل','active')`).run();
  db.prepare(`INSERT INTO product_variants(id,product_id,sku,name) VALUES ('v1','p1','SKU1-A','الحجم الأساسي')`).run();
  assert.throws(() => db.prepare(`INSERT INTO inventory(variant_id,on_hand,reserved)
    VALUES ('v1',1,2)`).run());
  assert.throws(() => db.prepare(`INSERT INTO cart_items(cart_id,variant_id,quantity)
    VALUES ('missing','v1',1)`).run());
});

test('records migration checksums and uses one central schema', () => {
  const db = createDatabase().database;
  const rows = db.prepare('SELECT id,checksum FROM schema_migrations ORDER BY id').all();
  assert.deepEqual(rows.map((row) => row.id), MIGRATIONS.map(migration=>migration.id));
  assert.ok(rows.every((row) => /^[a-f0-9]{64}$/.test(row.checksum)));
  db.prepare("INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('default-a','d-a','A','JOD',1)").run();
  assert.throws(() => db.prepare("INSERT INTO price_lists(id,code,name,currency,is_default) VALUES('default-b','d-b','B','USD',1)").run());
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='orders'").get().n, 1);
  for (const table of ['marketplace_sources','marketplace_partners','marketplace_listings','marketplace_approval_cases','marketplace_offers','marketplace_commission_rules','purchase_orders','purchase_order_lines','marketplace_lots']) {
    assert.equal(db.prepare('SELECT count(*) AS n FROM sqlite_master WHERE type=\'table\' AND name=?').get(table).n, 1, table);
  }
  assert.throws(() => db.prepare("INSERT INTO marketplace_sources(id,code,name,source_type) VALUES('s1','s1','Source','not-a-source')").run());
});

test('creates one program coordinator and a durable terminal registry', () => {
  const db = createDatabase().database;
  assert.equal(db.prepare("SELECT count(*) AS n FROM schema_migrations WHERE id='037_program_devices'").get().n, 1);
  db.prepare("INSERT INTO program_coordinators(program_id,main_device_id) VALUES('alaber','main-1')").run();
  db.prepare("INSERT INTO program_devices(program_id,device_id,role,main_device_id,registered_by) VALUES('alaber','main-1','main_server','main-1','manager-1')").run();
  db.prepare("INSERT INTO program_devices(program_id,device_id,role,main_device_id,registered_by) VALUES('alaber','terminal-1','terminal','main-1','manager-1')").run();
  assert.equal(db.prepare("SELECT count(*) AS n FROM program_devices WHERE program_id='alaber'").get().n, 2);
  assert.throws(() => db.prepare("INSERT INTO program_devices(program_id,device_id,role,main_device_id,registered_by) VALUES('alaber','main-2','main_server','main-2','manager-1')").run());
});

test('exposes an exact ordered migration manifest for restore drift checks', () => {
  const service = createDatabase();
  const rows = service.database.prepare('SELECT id,checksum FROM schema_migrations ORDER BY id').all();
  assert.equal(MIGRATION_MANIFEST.length, MIGRATIONS.length);
  assert.deepEqual(rows.map((row) => ({ id: row.id, checksum: row.checksum })), MIGRATION_MANIFEST);
  assert.deepEqual(MIGRATION_MANIFEST.map((migration) => migration.id), MIGRATIONS.map((migration) => migration.id));
});

test('scopes legacy role backfill to existing memberships without creating memberships', () => {
  const service=createDatabase();
  const db=service.database;
  db.exec(`DROP TABLE user_company_roles;
    CREATE TABLE user_roles (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL REFERENCES roles(id) ON DELETE RESTRICT,
      granted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      PRIMARY KEY(user_id,role_id));
    INSERT INTO users(id,email,password_hash,display_name,status) VALUES
      ('legacy-member','legacy@example.test','hash','Legacy Member','active'),
      ('legacy-outsider','outsider@example.test','hash','Legacy Outsider','active');
    INSERT INTO user_company_access(user_id,company_id) VALUES
      ('legacy-member','company-1'),('legacy-member','company-2');
    INSERT INTO user_roles(user_id,role_id,granted_by) VALUES
      ('legacy-member','role-admin','legacy-member'),('legacy-outsider','role-customer','legacy-member');`);
  db.exec(MIGRATIONS.find((migration) => migration.id === '033_company_scoped_roles').sql);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_company_roles WHERE user_id=?').get('legacy-member').n,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_company_roles WHERE user_id=?').get('legacy-outsider').n,0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM user_company_access WHERE user_id=?').get('legacy-outsider').n,0);
  const events=db.prepare("SELECT metadata_json FROM audit_log WHERE action='identity.role_scope_migrated' AND entity_id='legacy-member'").all();
  assert.equal(events.length,2);
  assert.deepEqual(events.map(row=>JSON.parse(row.metadata_json).companyId).sort(),['company-1','company-2']);
});

test('cost centers enforce company boundaries, branch warehouse typing, and immutable history', () => {
  const db=createDatabase().database;
  db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES('branch-a','company-1','BR-A','فرع أ','Branch A','branch')").run();
  db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES('branch-b','company-2','BR-B','فرع ب','Branch B','branch')").run();
  assert.throws(()=>db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type,parent_id) VALUES('bad-child','company-1','BAD','فرع','Branch','branch','branch-b')").run());
  db.prepare("UPDATE warehouses SET cost_center_id='branch-a' WHERE id='warehouse-company1-main'").run();
  assert.throws(()=>db.prepare("UPDATE warehouses SET cost_center_id='branch-a' WHERE id='warehouse-company2-main'").run());
  db.prepare("INSERT INTO cost_centers(id,company_id,code,name_ar,name_en,center_type) VALUES('dept-a','company-1','DP-A','قسم أ','Dept A','department')").run();
  assert.throws(()=>db.prepare("UPDATE warehouses SET cost_center_id='dept-a' WHERE id='warehouse-company1-main'").run());
  assert.throws(()=>db.prepare("UPDATE cost_centers SET code='BR-X' WHERE id='branch-a'").run());
  assert.throws(()=>db.prepare("DELETE FROM cost_centers WHERE id='branch-a'").run());
  db.prepare("INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description) VALUES('cc-draft','company-1','CC-1','JOD',datetime('now'),'test')").run();
  db.prepare("INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,debit_minor) VALUES('cc-line','cc-draft','company-1','company-1:1100',100)").run();
  assert.throws(()=>db.prepare("UPDATE journal_lines SET cost_center_id='branch-b' WHERE id='cc-line'").run());
});

test('database rejects unbalanced posting and freezes posted entries', () => {
  const db=createDatabase().database;
  db.prepare("UPDATE companies SET functional_currency='JOD' WHERE id='company-1'").run();
  const insert=db.prepare(`INSERT INTO journal_entries(id,company_id,entry_number,currency,occurred_at,description)
    VALUES(?,?,?,?,?,'test')`);
  insert.run('j1','company-1','J-1','JOD',new Date().toISOString());
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,debit_minor)
    VALUES('l1','j1','company-1','company-1:1100',100)`).run();
  assert.throws(()=>db.prepare("UPDATE journal_entries SET status='posted',posted_at=datetime('now') WHERE id='j1'").run());
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,credit_minor)
    VALUES('l2','j1','company-1','company-1:4100',100)`).run();
  db.prepare("UPDATE journal_entries SET status='posted',posted_at=datetime('now') WHERE id='j1'").run();
  assert.throws(()=>db.prepare("UPDATE journal_entries SET description='changed' WHERE id='j1'").run());
  assert.throws(()=>db.prepare("DELETE FROM journal_lines WHERE id='l1'").run());
  assert.throws(()=>db.prepare("DELETE FROM journal_entries WHERE id='j1'").run());
  insert.run('j2','company-1','J-2','JOD',new Date().toISOString());
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,debit_minor)
    VALUES('l3','j2','company-1','company-1:4100',100)`).run();
  db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,company_id,account_id,credit_minor)
    VALUES('l4','j2','company-1','company-1:1100',100)`).run();
  db.prepare("UPDATE journal_entries SET status='posted',posted_at=datetime('now') WHERE id='j2'").run();
  db.prepare(`INSERT INTO journal_reversals(original_entry_id,reversal_entry_id,reason)
    VALUES('j1','j2','correction')`).run();
  assert.throws(()=>db.prepare(`INSERT INTO journal_reversals(original_entry_id,reversal_entry_id,reason)
    VALUES('j1','j2','duplicate')`).run());
});
