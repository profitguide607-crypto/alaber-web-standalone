import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { DatabaseService } from '../dist/database.service.js';
import { AuthService } from '../dist/auth/auth.service.js';

process.env.AUTH_JWT_SECRET = 'test-secret-that-is-at-least-32-bytes-long';
const stores = [];
function createAuth() {
  const store = new DatabaseService(':memory:');
  stores.push(store);
  return new AuthService(store);
}
afterEach(() => { while (stores.length) stores.pop().onModuleDestroy(); });

test('registers a customer with a hashed password and validates a signed access token', async () => {
  const auth = createAuth();
  const tokens = await auth.register({ email: 'buyer@example.test', displayName: 'Buyer', password: 'correct-horse-battery' });
  assert.equal(tokens.tokenType, 'Bearer');
  assert.ok(tokens.accessToken.split('.').length === 3);
  const userId = auth.verifyAccess(tokens.accessToken).sub;
  const profile=auth.profile(userId);
  assert.deepEqual(profile.companyRoles, []);
  assert.equal('roles' in profile,false);
  assert.equal('permissions' in profile,false);
  await assert.rejects(auth.login('buyer@example.test', 'incorrect-password'), { status: 401 });
});

test('rotates a refresh token once and rejects reuse of the previous token', async () => {
  const auth = createAuth();
  const first = await auth.register({ email: 'rotate@example.test', displayName: 'Rotate', password: 'long-secure-password' });
  const second = await auth.refresh(first.refreshToken);
  assert.notEqual(second.refreshToken, first.refreshToken);
  assert.ok(auth.verifyAccess(second.accessToken).sub);
  await assert.rejects(auth.refresh(first.refreshToken), { status: 401 });
  await assert.rejects(auth.refresh(second.refreshToken), { status: 401 });
  await auth.logout(second.refreshToken);
  await assert.rejects(auth.refresh(second.refreshToken), { status: 401 });
});

test('immediately revokes access tokens when their session is logged out', async () => {
  const auth = createAuth();
  const tokens = await auth.register({
    email: 'logout@example.test',
    displayName: 'Logout',
    password: 'long-secure-password',
  });

  assert.equal(auth.verifyAccess(tokens.accessToken).sub.length > 0, true);
  await auth.logout(tokens.refreshToken);
  assert.throws(() => auth.verifyAccess(tokens.accessToken), { status: 401 });
});

test('changes the password and revokes other refresh-session families', async () => {
  const auth = createAuth();
  const first = await auth.register({
    email: 'password-change@example.test',
    displayName: 'Password Change',
    password: 'old-secure-password',
  });
  const current = auth.verifyAccess(first.accessToken);
  const other = await auth.login('password-change@example.test', 'old-secure-password');
  const otherClaims = auth.verifyAccess(other.accessToken);

  await assert.rejects(
    auth.changePassword(current.sub, current.sid, 'wrong-current-password', 'new-secure-password'),
    { status: 401 },
  );

  await auth.changePassword(current.sub, current.sid, 'old-secure-password', 'new-secure-password');
  assert.ok(auth.verifyAccess(first.accessToken));
  assert.throws(() => auth.verifyAccess(other.accessToken), { status: 401 });
  await assert.rejects(auth.refresh(other.refreshToken), { status: 401 });
  await assert.rejects(auth.login('password-change@example.test', 'old-secure-password'), { status: 401 });

  const sessions = auth.listSessions(current.sub, current.sid);
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].familyId, current.sid);
  assert.equal(sessions[0].isCurrent, true);
  assert.equal(otherClaims.sub, current.sub);
  const audit = auth.store.database.prepare(
    "SELECT action,metadata_json FROM audit_log WHERE actor_user_id=? AND action='auth.password_changed'",
  ).get(current.sub);
  assert.equal(audit.action, 'auth.password_changed');
  assert.deepEqual(JSON.parse(audit.metadata_json), { revokedSessions: 1, preservedFamilyId: current.sid });
  assert.ok(await auth.login('password-change@example.test', 'new-secure-password'));
});

test('password change does not commit after the initiating session is revoked', async () => {
  const auth = createAuth();
  const email = 'revoked-change@example.test';
  const password = 'test-password-before-change';
  const first = await auth.register({ email, displayName: 'Review account', password });
  const claims = auth.verifyAccess(first.accessToken);
  const other = await auth.login(email, password);
  const hashPassword = auth.hashPassword.bind(auth);
  auth.hashPassword = async (value) => {
    const hash = await hashPassword(value);
    await auth.logout(first.refreshToken);
    return hash;
  };
  await assert.rejects(auth.changePassword(claims.sub, claims.sid, password, 'test-password-after-change'), { status: 401 });
  assert.ok(auth.verifyAccess(other.accessToken));
  assert.equal(auth.store.database.prepare("SELECT count(*) AS n FROM audit_log WHERE action='auth.password_changed'").get().n, 0);
  assert.ok(await auth.login(email, password));
});

test('lists only owned active sessions and revokes a different family with an audit event',async()=>{
  const auth=createAuth();
  const first=await auth.register({email:'sessions@example.test',displayName:'Sessions',password:'long-secure-password'});
  const current=auth.verifyAccess(first.accessToken);
  const second=await auth.login('sessions@example.test','long-secure-password');
  const other=auth.verifyAccess(second.accessToken);
  const sessions=auth.listSessions(current.sub,current.sid);
  assert.equal(sessions.length,2);
  assert.equal(sessions.find((item)=>item.familyId===current.sid).isCurrent,true);
  assert.equal(sessions.find((item)=>item.familyId===other.sid).isCurrent,false);
  const originalStart=sessions.find((item)=>item.familyId===current.sid).startedAt;
  await auth.refresh(first.refreshToken);
  assert.equal(auth.listSessions(current.sub,current.sid).find((item)=>item.familyId===current.sid).startedAt,originalStart);
  assert.equal('token_hash' in sessions[0],false);
  assert.throws(()=>auth.revokeSession(current.sub,current.sid,current.sid),{status:409});
  const outsider=await auth.register({email:'outsider@example.test',displayName:'Outsider',password:'long-secure-password'});
  const outsiderClaims=auth.verifyAccess(outsider.accessToken);
  assert.throws(()=>auth.revokeSession(outsiderClaims.sub,other.sid,outsiderClaims.sid),{status:404});
  assert.deepEqual(auth.revokeSession(current.sub,other.sid,current.sid),{status:'revoked'});
  assert.throws(()=>auth.verifyAccess(second.accessToken),{status:401});
  assert.ok(auth.verifyAccess(first.accessToken));
  assert.equal(auth.listSessions(current.sub,current.sid).length,1);
  assert.equal(auth.store.database.prepare("SELECT count(*) AS n FROM audit_log WHERE actor_user_id=? AND action='auth.session_revoked'").get(current.sub).n,1);
});

test('rejects tampering with access-token signature', async () => {
  const auth = createAuth();
  const token = await auth.register({ email: 'tamper@example.test', displayName: 'Tamper', password: 'long-secure-password' });
  const parts = token.accessToken.split('.');
  parts[1] = Buffer.from(JSON.stringify({ sub: 'root', exp: 9999999999 })).toString('base64url');
  assert.throws(() => auth.verifyAccess(parts.join('.')), { status: 401 });
});

test('rate-limits repeated failed login attempts by principal and source', async () => {
  const auth=createAuth();
  await auth.register({ email:'throttle@example.test',displayName:'Throttle',password:'long-secure-password' });
  for (let i=0;i<10;i++) await assert.rejects(auth.login('throttle@example.test','wrong-password','127.0.0.8'),{status:401});
  await assert.rejects(auth.login('throttle@example.test','long-secure-password','127.0.0.8'),{status:401});
});
test('rate-limits repeated registrations by source and phone without storing plaintext identifiers', async () => {
  const auth=createAuth();
  const source='203.0.113.44';
  const phone='+15550000044';
  const first=await auth.register({email:'register-limit-0@example.test',phone,displayName:'Register Limit',password:'long-secure-password'},source);
  for(let i=1;i<5;i++) await assert.rejects(auth.register({email:`register-limit-${i}@example.test`,phone,displayName:'Register Limit',password:'long-secure-password'},source),{status:409});
  await assert.rejects(
    auth.register({email:'register-limit-blocked@example.test',phone,displayName:'Register Limit',password:null},source),
    (error)=>error.status===429 && error.message==='Too many registration attempts. Please try again later.',
  );
  const attempts=auth.store.database.prepare('SELECT principal_hash,source_hash FROM login_attempts').all();
  assert.equal(attempts.length,10);
  assert.equal(JSON.stringify(attempts).includes(source),false);
  assert.equal(JSON.stringify(attempts).includes(phone),false);
  assert.equal(JSON.stringify(attempts).includes('register-limit-0@example.test'),false);
  assert.ok(await auth.login('register-limit-0@example.test','long-secure-password',source));
  assert.ok(first.accessToken);
});

test('rolls back session issuance when the login audit write fails', async () => {
  const auth = createAuth();
  const input = { email: 'login-audit@example.test', displayName: 'Audit fixture', password: 'fixture-login-password' };
  const initial = await auth.register(input);
  const claims = auth.verifyAccess(initial.accessToken);
  const db = auth.store.database;
  db.exec(`CREATE TEMP TRIGGER reject_test_login_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'auth.login' BEGIN SELECT RAISE(ABORT, 'test audit unavailable'); END;`);
  await assert.rejects(auth.login(input.email, input.password), /test audit unavailable/);
  assert.equal(db.prepare('SELECT count(*) AS n FROM refresh_sessions WHERE user_id=?').get(claims.sub).n, 1);
  assert.ok(auth.verifyAccess(initial.accessToken));
  db.exec('DROP TRIGGER reject_test_login_audit');
  const next = await auth.login(input.email, input.password);
  assert.equal(auth.verifyAccess(next.accessToken).sub, claims.sub);
});

test('registration is atomic when its initial session audit fails', async () => {
  const auth = createAuth();
  const db = auth.store.database;
  const input = { email: 'register-audit@example.test', displayName: 'Registration fixture', password: 'fixture-registration-password' };
  const snapshot = () => ['users', 'account_contacts', 'refresh_sessions', 'audit_log']
    .map((table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n);
  const before = snapshot();
  db.exec(`CREATE TEMP TRIGGER reject_registration_session_audit BEFORE INSERT ON audit_log
    WHEN NEW.action = 'auth.login' BEGIN SELECT RAISE(ABORT, 'test audit unavailable'); END;`);
  await assert.rejects(auth.register(input), /test audit unavailable/);
  assert.deepEqual(snapshot(), before);
  assert.ok(db.prepare('SELECT count(*) AS n FROM login_attempts').get().n > 0);
  db.exec('DROP TRIGGER reject_registration_session_audit');
  const tokens = await auth.register(input);
  const profile = auth.profile(auth.verifyAccess(tokens.accessToken).sub);
  assert.deepEqual(profile.companyRoles, []);
  assert.deepEqual(snapshot(), before.map((n, i) => n + (i === 3 ? 2 : 1)));
});

test('session revocation requires an active initiating session and preserves the other session on denial', async () => {
  const auth = createAuth();
  const input = { email: 'session-policy@example.test', displayName: 'Session fixture', password: 'fixture-session-password' };
  const initial = await auth.register(input);
  const initiator = auth.verifyAccess(initial.accessToken);
  const other = await auth.login(input.email, input.password);
  const target = auth.verifyAccess(other.accessToken);
  await auth.logout(initial.refreshToken);
  assert.throws(() => auth.revokeSession(initiator.sub, target.sid, initiator.sid), { status: 401 });
  assert.ok(auth.verifyAccess(other.accessToken));
  const audit = auth.store.database.prepare("SELECT count(*) AS n FROM audit_log WHERE actor_user_id=? AND action='auth.session_revoked'");
  assert.equal(audit.get(initiator.sub).n, 0);
});
