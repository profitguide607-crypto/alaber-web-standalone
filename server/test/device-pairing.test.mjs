import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseService } from '../dist/database.service.js';
import { AccountingService } from '../dist/accounting/accounting.service.js';
import { DeviceService } from '../dist/devices/device.service.js';
import { DevicePairingService } from '../dist/devices/device-pairing.service.js';
import { PairingTransportGuard } from '../dist/devices/device-pairing.controller.js';
import { PairedDeviceGuard } from '../dist/devices/paired-device.guard.js';

// Identity/device metadata only. No orders, sales, stock, payments or journals.
function fixture(fn) {
  const store = new DatabaseService(':memory:');
  const db = store.database;
  try {
    for (const id of ['owner','customer','other']) {
      db.prepare("INSERT INTO users(id,email,password_hash,display_name,status) VALUES(?,?,?,'Identity probe','active')").run(id,`${id}@example.invalid`,'unusable-test-credential');
      db.prepare('INSERT INTO user_company_access(user_id,company_id) VALUES(?,?)').run(id,'company-1');
      db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id) VALUES(?,?,?)').run(id,'company-1',id==='owner'?'role-admin':'role-customer');
    }
    const accounting = new AccountingService(store);
    const devices = new DeviceService(store,accounting);
    devices.register('owner',{programId:'identity-program',deviceId:'main-device',companyId:'company-1',role:'main_server'});
    const pairing = new DevicePairingService(store,accounting,devices);
    const input = {programId:'identity-program',companyId:'company-1',targetUserId:'customer',role:'customer_web'};
    fn({db,store,accounting,devices,pairing,input});
    for (const table of ['orders','sales_invoices','journal_entries']) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,0);
    }
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  } finally { store.onModuleDestroy(); }
}

test('single-use pairing binds current user/company/device without granting permissions', () => fixture(({db,pairing,input}) => {
  const before = db.prepare("SELECT role_id FROM user_company_roles WHERE user_id='customer'").all();
  const ticket = pairing.create('owner',input);
  assert.equal(db.prepare('SELECT token_hash FROM device_pairing_tickets').get().token_hash.includes(ticket.token),false);
  assert.throws(()=>pairing.claim('other',{token:ticket.token,deviceId:'terminal-1'}));
  const paired = pairing.claim('customer',{token:ticket.token,deviceId:'terminal-1'});
  assert.equal(pairing.verify('customer',input.programId,'terminal-1',paired.deviceToken),'company-1');
  assert.deepEqual(db.prepare("SELECT role_id FROM user_company_roles WHERE user_id='customer'").all(),before);
  assert.throws(()=>pairing.claim('customer',{token:ticket.token,deviceId:'terminal-2'}));
  assert.throws(()=>pairing.verify('other',input.programId,'terminal-1',paired.deviceToken));
  pairing.revoke('owner',input.programId,'terminal-1');
  assert.throws(()=>pairing.verify('customer',input.programId,'terminal-1',paired.deviceToken));
}));

test('expired ticket and main-server role cannot be claimed; revoked issuer is rechecked', () => fixture(({db,pairing,input}) => {
  assert.throws(()=>pairing.create('owner',{...input,role:'main_server'}));
  assert.throws(()=>pairing.create('customer',input));
  assert.throws(()=>pairing.create('owner',{...input,companyId:'company-2'}));
  const expired=pairing.create('owner',input);
  db.prepare("UPDATE device_pairing_tickets SET expires_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(expired.ticketId);
  assert.throws(()=>pairing.claim('customer',{token:expired.token,deviceId:'terminal-expired'}));
  const ticket=pairing.create('owner',input);
  db.prepare("DELETE FROM user_company_roles WHERE user_id='owner'").run();
  assert.throws(()=>pairing.claim('customer',{token:ticket.token,deviceId:'terminal-revoked'}));
  assert.equal(db.prepare('SELECT consumed_at FROM device_pairing_tickets WHERE id=?').get(ticket.ticketId).consumed_at,null);
}));

test('device ID collision rolls back ticket and never overwrites main/server role', () => fixture(({db,pairing,input}) => {
  const ticket=pairing.create('owner',input);
  assert.throws(()=>pairing.claim('customer',{token:ticket.token,deviceId:'main-device'}));
  assert.equal(db.prepare('SELECT consumed_at FROM device_pairing_tickets WHERE id=?').get(ticket.ticketId).consumed_at,null);
  assert.equal(db.prepare("SELECT role FROM program_devices WHERE device_id='main-device'").get().role,'main_server');
}));

test('pairing transport rejects unencrypted LAN and spoofed forwarded TLS', () => {
  const guard=new PairingTransportGuard();
  const context=r=>({switchToHttp:()=>({getRequest:()=>r})});
  assert.throws(()=>guard.canActivate(context({ip:'192.168.1.5',raw:{socket:{}},headers:{host:'192.168.1.7','x-forwarded-proto':'https'}})));
  assert.equal(guard.canActivate(context({ip:'127.0.0.1',raw:{socket:{}},headers:{host:'127.0.0.1:3000'}})),true);
  assert.equal(guard.canActivate(context({ip:'192.168.1.5',raw:{socket:{encrypted:true}},headers:{host:'local.example'}})),true);
});

test('paired sync guard rejects downgrade, missing proof and body/header device mismatch', () => {
  const previous=process.env.REQUIRE_PAIRED_DEVICES;
  try {
    process.env.REQUIRE_PAIRED_DEVICES='true';
    let verified=0;
    const guard=new PairedDeviceGuard({verify(){verified++;}});
    const context=r=>({switchToHttp:()=>({getRequest:()=>r})});
    assert.throws(()=>guard.canActivate(context({headers:{}})));
    assert.throws(()=>guard.canActivate(context({headers:{'x-alaber-program':'p','x-alaber-device':'a','x-alaber-device-token':'token'},body:{deviceId:'b'}})));
    assert.equal(verified,0);
    assert.equal(guard.canActivate(context({userId:'customer',headers:{'x-alaber-program':'p','x-alaber-device':'a','x-alaber-device-token':'token'},body:{deviceId:'a'}})),true);
    assert.equal(verified,1);
  } finally { if(previous===undefined)delete process.env.REQUIRE_PAIRED_DEVICES;else process.env.REQUIRE_PAIRED_DEVICES=previous; }
});

test('invitation creation rolls back on audit failure without consuming quota', () => fixture(({db,pairing,input}) => {
  db.exec(`CREATE TEMP TRIGGER reject_invite_audit BEFORE INSERT ON audit_log
    WHEN NEW.action='device.pairing.created' BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END;`);
  assert.throws(() => pairing.create('owner',input), /test audit unavailable/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM device_pairing_tickets').get().n,0);
  db.exec('DROP TRIGGER reject_invite_audit');
  const retry=pairing.create('owner',input);
  assert.ok(retry.ticketId);
  assert.equal(db.prepare("SELECT count(*) AS n FROM audit_log WHERE action='device.pairing.created'").get().n,1);
}));

test('revocation rolls back both device records when audit storage fails', () => fixture(({db,pairing,input}) => {
  const ticket = pairing.create('owner',input);
  const device = 'audit-terminal';
  const paired = pairing.claim('customer',{token:ticket.token,deviceId:device});
  db.exec(`CREATE TEMP TRIGGER reject_revoke_audit BEFORE INSERT ON audit_log
    WHEN NEW.action='device.pairing.revoked' BEGIN SELECT RAISE(ABORT,'test audit unavailable'); END;`);
  assert.throws(() => pairing.revoke('owner',input.programId,device), /test audit unavailable/);
  assert.equal(pairing.verify('customer',input.programId,device,paired.deviceToken),input.companyId);
  db.exec('DROP TRIGGER reject_revoke_audit');
  assert.deepEqual(pairing.revoke('owner',input.programId,device),{revoked:true});
}));

test('main device registration persists neither row if device storage fails', () => fixture(({db,devices}) => {
  const input = {programId:'registration-atomic',deviceId:'registration-main',companyId:'company-1',role:'main_server'};
  db.exec(`CREATE TEMP TRIGGER reject_registration_device BEFORE INSERT ON program_devices
    WHEN NEW.program_id='registration-atomic' BEGIN SELECT RAISE(ABORT,'test device storage unavailable'); END;`);
  assert.throws(() => devices.register('owner', input), /test device storage unavailable/);
  assert.equal(db.prepare('SELECT 1 FROM program_coordinators WHERE program_id=?').get(input.programId),undefined);
  assert.equal(db.prepare('SELECT 1 FROM program_devices WHERE program_id=?').get(input.programId),undefined);
  db.exec('DROP TRIGGER reject_registration_device');
  assert.equal(devices.register('owner', input).status,'active');
}));
