import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
process.env.AUTH_JWT_SECRET='test-secret-that-is-at-least-32-bytes-long';
const stores=[];
function setup() {const db=new DatabaseService(':memory:');stores.push(db);return {db:db.database,auth:new AuthService(db)};}
afterEach(()=>{while(stores.length)stores.pop().onModuleDestroy();});
test('duplicate contact returns confirmation warning, then creates an isolated account when explicitly accepted',async()=>{
  const {auth,db}=setup();
  const input={email:'shared@example.test',phone:'+967777408477',displayName:'First',password:'correct-horse-battery'};
  const first=await auth.register(input,'registration-source-one');
  const n=db.prepare('SELECT count(*) AS n FROM users').get().n;
  await assert.rejects(auth.register({...input,displayName:'Second'},'registration-source-two'),e=>{
    assert.equal(e.getStatus(),409);assert.equal(e.getResponse().code,'duplicate_contact_confirmation_required');return true;
  });
  assert.equal(db.prepare('SELECT count(*) AS n FROM users').get().n,n);
  const second=await auth.register({...input,displayName:'Second',password:'second-password-secret',allowDuplicateContact:true},'registration-source-three');
  assert.notEqual(first.loginIdentifier,second.loginIdentifier);
  const login=await auth.login(second.loginIdentifier,'second-password-secret','login-source');
  const claims=auth.verifyAccess(login.accessToken);
  const profile=auth.profile(claims.sub);
  assert.equal(profile.user.email,'shared@example.test');assert.equal(profile.user.phone,'+967777408477');
  assert.equal(profile.user.login_identifier,second.loginIdentifier);assert.deepEqual(profile.companyRoles,[]);
  await assert.rejects(auth.login(first.loginIdentifier,'second-password-secret','different-login-source'));
});
test('shared phone with different email does not merge customer accounts or change existing credentials',async()=>{
  const {auth,db}=setup();
  const one=await auth.register({email:'one@example.test',phone:'+962790000000',displayName:'One',password:'first-account-password'},'shared-phone-one');
  const two=await auth.register({email:'two@example.test',phone:'+962790000000',displayName:'Two',password:'second-account-password',allowDuplicateContact:true},'shared-phone-two');
  assert.notEqual(one.loginIdentifier,two.loginIdentifier);
  assert.equal(db.prepare("SELECT count(*) AS n FROM account_contacts WHERE phone='+962790000000'").get().n,2);
});
