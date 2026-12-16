import { registerContact, registrationContact, normalizeRegistrationPhone } from './contact-registration';
import { SERVER_ARGON2_PARAMS, ARGON2_PREFIX, CredentialVerificationBusy, runCredentialKdfQueued, verifyStoredPassword } from './password-verifier';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { createHmac, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ConflictException, HttpException, HttpStatus, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { DatabaseService } from '../database.service';

const scrypt = promisify(scryptCallback);
const ACCESS_SECONDS = 15 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
const REGISTRATION_WINDOW_MINUTES = 15;
const REGISTRATION_PRINCIPAL_LIMIT = 5;
const REGISTRATION_SOURCE_LIMIT = 20;
type Claims = { sub: string; sid: string; jti: string; iat: number; exp: number; iss: string; aud: string };

@Injectable()
export class AuthService {
  constructor(private readonly store: DatabaseService) {}

  async register(input: { email?: string; phone?: string; displayName: string; password: string; allowDuplicateContact?:boolean }, sourceAddress = 'unknown') {
    const { email, phone } = registrationContact(input);
    const normalizedSource = sourceAddress.trim() || 'unknown';
    const principalHashes = [
      ...(email ? [this.tokenHash(`register:principal:email:${email.toLowerCase()}`)] : []),
      ...(phone ? [this.tokenHash(`register:principal:phone:${phone}`)] : []),
    ];
    const sourceHash = this.tokenHash(`register:source:${normalizedSource}`);
    const db = this.store.database;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare("DELETE FROM login_attempts WHERE attempted_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").run();
      const sourceAttempts = db.prepare(`SELECT count(DISTINCT substr(id,1,36)) AS n FROM login_attempts
        WHERE source_hash=? AND attempted_at > strftime('%Y-%m-%dT%H:%M:%fZ','now',?)`).get(
        sourceHash, `-${REGISTRATION_WINDOW_MINUTES} minutes`,
      ) as { n: number };
      const principalAttempts = db.prepare(`SELECT count(*) AS n FROM login_attempts
        WHERE principal_hash IN (${principalHashes.map(() => '?').join(',')})
        AND attempted_at > strftime('%Y-%m-%dT%H:%M:%fZ','now',?)`).get(
        ...principalHashes, `-${REGISTRATION_WINDOW_MINUTES} minutes`,
      ) as { n: number };
      if (sourceAttempts.n >= REGISTRATION_SOURCE_LIMIT || principalAttempts.n >= REGISTRATION_PRINCIPAL_LIMIT) {
        throw new HttpException('Too many registration attempts. Please try again later.', HttpStatus.TOO_MANY_REQUESTS);
      }
      const attemptId = randomUUID();
      const insertAttempt = db.prepare('INSERT INTO login_attempts(id,principal_hash,source_hash) VALUES(?,?,?)');
      principalHashes.forEach((principalHash, index) => insertAttempt.run(`${attemptId}:${index}`, principalHash, sourceHash));
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    const id = randomUUID();
    const hash = await this.hashPassword(input.password);
    db.exec('BEGIN IMMEDIATE');
    try {
      const loginIdentifier=registerContact(db,id,{email,phone,displayName:input.displayName.trim(),allowDuplicateContact:input.allowDuplicateContact},hash);
      db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id)
        VALUES(?,?,'auth.register','user',?)`).run(randomUUID(), id, id);
      // A failed initial sign-in must not leave a partially registered account.
      const result = {...this.issueTokens(id),loginIdentifier};
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      if (String(error).includes('UNIQUE constraint failed: users.')) {
        throw new ConflictException('Email or phone already registered');
      }
      throw error;
    }
  }

  async login(identifier: string, password: string, sourceAddress = 'unknown') {
    let phoneAlias = identifier.trim();
    try { phoneAlias = normalizeRegistrationPhone(phoneAlias); } catch { /* Existing email/username stays valid. */ }
    const principalHash = this.tokenHash(phoneAlias.toLowerCase());
    const sourceHash = this.tokenHash(sourceAddress);
    const db = this.store.database;
    db.prepare("DELETE FROM login_attempts WHERE attempted_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')").run();
    const recent = db.prepare(`SELECT count(*) AS n FROM login_attempts
      WHERE attempted_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-15 minutes')
      AND (principal_hash=? OR source_hash=?)`).get(principalHash,sourceHash) as { n: number };
    if (recent.n >= 10) throw new UnauthorizedException('Invalid credentials');
    const user = this.store.database.prepare(`SELECT id,password_hash,status FROM users
      WHERE email = ? COLLATE NOCASE OR phone = ? OR phone = ?
      ORDER BY CASE WHEN email = ? COLLATE NOCASE OR phone = ? THEN 0 ELSE 1 END LIMIT 1`)
      .get(identifier.trim(), identifier.trim(), phoneAlias, identifier.trim(), identifier.trim()) as
      { id: string; password_hash: string; status: string } | undefined;
    const dummyHash = `scrypt$${Buffer.alloc(16).toString('base64url')}$${Buffer.alloc(64).toString('base64url')}`;
    const passwordMatches = await this.verifyPassword(password, user?.password_hash ?? dummyHash);
    if (!user || !passwordMatches || user.status !== 'active') {
      db.prepare('INSERT INTO login_attempts(id,principal_hash,source_hash) VALUES(?,?,?)')
        .run(randomUUID(),principalHash,sourceHash);
      throw new UnauthorizedException('Invalid credentials');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      // Password verification yielded before this write. Require the same
      // credential and active account while creating the audited session.
      const eligible = db.prepare("SELECT 1 FROM users WHERE id=? AND status='active' AND password_hash=?")
        .get(user.id, user.password_hash);
      if (!eligible) throw new UnauthorizedException('Invalid credentials');
      db.prepare('DELETE FROM login_attempts WHERE principal_hash=? AND source_hash=?').run(principalHash,sourceHash);
      const tokens = this.issueTokens(user.id);
      db.exec('COMMIT');
      return tokens;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  async refresh(refreshToken: string) {
    const oldHash = this.tokenHash(refreshToken);
    const db = this.store.database;
    const nextToken = randomBytes(48).toString('base64url');
    const nextId = randomUUID();
    db.exec('BEGIN IMMEDIATE');
    let replayDetected = false;
    let response: ReturnType<AuthService['tokenResponse']> | undefined;
    try {
      const session = db.prepare(`SELECT s.id,s.user_id,s.family_id,s.revoked_at,s.expires_at,u.status
        FROM refresh_sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?`).get(oldHash) as
        { id: string; user_id: string; family_id: string | null; revoked_at: string | null; expires_at: string; status: string } | undefined;
      if (!session || session.status !== 'active' || session.expires_at <= new Date().toISOString()) {
        throw new UnauthorizedException('Invalid refresh token');
      }
      if (session.revoked_at) {
        const familyId = session.family_id ?? session.id;
        db.prepare(`UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          WHERE family_id=? AND revoked_at IS NULL`).run(familyId);
        db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
          VALUES(?,?,'auth.refresh_reuse_detected','session',?,?)`)
          .run(randomUUID(),session.user_id,session.id,JSON.stringify({ familyId }));
        replayDetected = true;
      } else {
        this.insertSession(nextId,session.user_id,nextToken,session.family_id ?? session.id);
        db.prepare(`UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),replaced_by=? WHERE id=?`)
          .run(nextId,session.id);
        db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id)
          VALUES(?,?,'auth.refresh','session',?)`).run(randomUUID(),session.user_id,nextId);
        response = this.tokenResponse(session.user_id,nextToken,session.family_id ?? session.id);
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (replayDetected) throw new UnauthorizedException('Refresh token reuse detected; session family revoked');
    return response!;
  }

  async logout(refreshToken: string): Promise<void> {
    const db=this.store.database;
    const session=db.prepare('SELECT id,user_id,family_id FROM refresh_sessions WHERE token_hash=?')
      .get(this.tokenHash(refreshToken)) as { id:string;user_id:string;family_id:string | null } | undefined;
    if (!session) return;
    const familyId=session.family_id??session.id;
    db.exec('BEGIN IMMEDIATE');
    try {
      const result=db.prepare(`UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE user_id=? AND COALESCE(family_id,id)=? AND revoked_at IS NULL`).run(session.user_id,familyId);
      if(result.changes>0) db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'auth.logout','session',?,?)`).run(randomUUID(),session.user_id,familyId,JSON.stringify({result:'revoked'}));
      db.exec('COMMIT');
    } catch(error){db.exec('ROLLBACK');throw error;}
  }

  async changePassword(userId: string, currentFamilyId: string, currentPassword: string, newPassword: string): Promise<void> {
    const db = this.store.database;
    const user = db.prepare('SELECT password_hash,status FROM users WHERE id=?').get(userId) as
      { password_hash: string; status: string } | undefined;
    if (!user || user.status !== 'active' || !(await this.verifyPassword(currentPassword, user.password_hash))) {
      throw new UnauthorizedException('Invalid current password');
    }

    const newHash = await this.hashPassword(newPassword);
    db.exec('BEGIN IMMEDIATE');
    try {
      // Password work yields to other requests. Recheck the initiating session
      // inside the write transaction, including ownership and current expiry.
      const active = db.prepare(`SELECT 1 FROM refresh_sessions
        WHERE user_id=? AND COALESCE(family_id,id)=? AND revoked_at IS NULL
          AND expires_at>? LIMIT 1`).get(userId, currentFamilyId, new Date().toISOString());
      if (!active) throw new UnauthorizedException('Session is no longer active');
      const changed = db.prepare(`UPDATE users SET password_hash=?
        WHERE id=? AND password_hash=? AND status='active'`).run(newHash, userId, user.password_hash);
      if (changed.changes !== 1) throw new UnauthorizedException('Invalid current password');

      const revoked = db.prepare(`UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE user_id=? AND COALESCE(family_id,id)<>? AND revoked_at IS NULL`).run(userId, currentFamilyId);
      db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'auth.password_changed','user',?,?)`).run(
        randomUUID(), userId, userId, JSON.stringify({ revokedSessions: revoked.changes, preservedFamilyId: currentFamilyId }),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  listSessions(userId:string,currentFamilyId:string) {
    const now=new Date().toISOString();
    const rows=this.store.database.prepare(`WITH active_families AS (
      SELECT user_id,COALESCE(family_id,id) AS familyId,MAX(expires_at) AS expiresAt FROM refresh_sessions
      WHERE user_id=? AND revoked_at IS NULL AND expires_at>? GROUP BY user_id,COALESCE(family_id,id)
    ) SELECT active.familyId,(SELECT MIN(history.created_at) FROM refresh_sessions history
      WHERE history.user_id=active.user_id AND COALESCE(history.family_id,history.id)=active.familyId) AS startedAt,
      active.expiresAt,active.familyId=? AS isCurrent FROM active_families active ORDER BY startedAt DESC`)
      .all(userId,now,currentFamilyId) as
      {familyId:string;startedAt:string;expiresAt:string;isCurrent:number}[];
    return rows.map(row=>({...row,isCurrent:Boolean(row.isCurrent)}));
  }

  revokeSession(userId:string,familyId:string,currentFamilyId:string) {
    const db=this.store.database;
    db.exec('BEGIN IMMEDIATE');
    try {
      const now=new Date().toISOString();
      const initiatingSession=db.prepare(`SELECT 1 FROM refresh_sessions s JOIN users u ON u.id=s.user_id
        WHERE s.user_id=? AND COALESCE(s.family_id,s.id)=? AND s.revoked_at IS NULL
          AND s.expires_at>? AND u.status='active' LIMIT 1`).get(userId,currentFamilyId,now);
      if(!initiatingSession) throw new UnauthorizedException('Session is no longer active');
      if(familyId===currentFamilyId) throw new ConflictException('Use sign out to revoke the current session');
      const session=db.prepare(`SELECT 1 AS active FROM refresh_sessions WHERE user_id=?
        AND COALESCE(family_id,id)=? AND revoked_at IS NULL AND expires_at>? LIMIT 1`).get(userId,familyId,now);
      if(!session) throw new NotFoundException('Session not found');
      const result=db.prepare(`UPDATE refresh_sessions SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
        WHERE user_id=? AND COALESCE(family_id,id)=? AND revoked_at IS NULL AND expires_at>?`).run(userId,familyId,now);
      if(result.changes===0) throw new NotFoundException('Session not found');
      db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'auth.session_revoked','session',?,?)`).run(randomUUID(),userId,familyId,JSON.stringify({result:'revoked'}));
      db.exec('COMMIT');
      return {status:'revoked'};
    } catch(error){db.exec('ROLLBACK');throw error;}
  }

  verifyAccess(token: string): Claims {
    const parts = token.split('.');
    if (parts.length !== 3) throw new UnauthorizedException('Invalid access token');
    const expected = createHmac('sha256', this.secret()).update(`${parts[0]}.${parts[1]}`).digest();
    let received: Buffer;
    try { received = Buffer.from(parts[2], 'base64url'); } catch { throw new UnauthorizedException(); }
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) throw new UnauthorizedException('Invalid access token');
    let claims: Claims;
    try {
      const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString()) as { alg?: string; typ?: string };
      if (header.alg !== 'HS256' || header.typ !== 'JWT') throw new Error();
      claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as Claims;
      if (!claims.sub || !claims.sid || !claims.jti || !Number.isInteger(claims.exp) || !Number.isInteger(claims.iat)
        || claims.exp <= Math.floor(Date.now() / 1000) || claims.iss !== 'alaber-api' || claims.aud !== 'alaber-app') throw new Error();
    } catch { throw new UnauthorizedException('Expired or invalid access token'); }
    const activeSession = this.store.database.prepare(`SELECT 1 AS active
      FROM refresh_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.family_id=? AND s.revoked_at IS NULL
        AND s.expires_at > ? AND u.id=? AND u.status='active'
      LIMIT 1`).get(claims.sid, new Date().toISOString(), claims.sub);
    if (!activeSession) throw new UnauthorizedException('Revoked or expired access token');
    return claims;
  }

  profile(userId: string) {
    const user = this.store.database.prepare(`SELECT u.id,COALESCE(c.email,u.email) AS email,COALESCE(c.phone,u.phone) AS phone,u.email AS login_identifier,u.phone AS login_phone,u.display_name,u.status FROM users u LEFT JOIN account_contacts c ON c.user_id=u.id WHERE u.id=?`).get(userId);
    if (!user || user.status !== 'active') throw new UnauthorizedException();
    const grants=this.store.database.prepare(`SELECT ur.company_id,r.code AS role_code,p.code AS permission_code
      FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id
      LEFT JOIN role_permissions rp ON rp.role_id=r.id LEFT JOIN permissions p ON p.id=rp.permission_id
      WHERE ur.user_id=? ORDER BY ur.company_id,r.code,p.code`).all(userId) as
      {company_id:string;role_code:string;permission_code:string|null}[];
    const scopes=new Map<string,{companyId:string;roles:Set<string>;permissions:Set<string>}>();
    for(const grant of grants) {
      const scope=scopes.get(grant.company_id)??{companyId:grant.company_id,roles:new Set<string>(),permissions:new Set<string>()};
      scope.roles.add(grant.role_code);if(grant.permission_code)scope.permissions.add(grant.permission_code);scopes.set(grant.company_id,scope);
    }
    const companyRoles=[...scopes.values()].map(scope=>({companyId:scope.companyId,roles:[...scope.roles],permissions:[...scope.permissions]}));
    return {user,companyRoles};
  }

  private async hashPassword(password: string): Promise<string> {
    // Argon2id for every new credential write, under the process-wide KDF bound.
    // Stored hashes are never rewritten here: existing scrypt and imported
    // local-argon2id-v1 records keep verifying unchanged.
    const salt = randomBytes(16);
    let derived: Uint8Array | undefined;
    try {
      derived = await runCredentialKdfQueued(() => argon2idAsync(Buffer.from(password, 'utf8'), salt, SERVER_ARGON2_PARAMS));
      return `${ARGON2_PREFIX}$${salt.toString('base64url')}$${Buffer.from(derived).toString('base64url')}`;
    } catch (error) {
      if (error instanceof CredentialVerificationBusy) throw new ServiceUnavailableException('Authentication temporarily busy');
      throw error;
    } finally { derived?.fill(0); salt.fill(0); }
  }

  private async verifyPassword(password: string, stored: string): Promise<boolean> {
    try { return await verifyStoredPassword(password, stored); }
    catch (error) {
      if (error instanceof CredentialVerificationBusy) {
        throw new ServiceUnavailableException('Authentication temporarily busy');
      }
      throw error;
    }
  }

  private issueTokens(userId: string) {
    const refreshToken = randomBytes(48).toString('base64url');
    const sessionId = randomUUID();
    this.insertSession(sessionId,userId,refreshToken,sessionId);
    this.store.database.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id)
      VALUES(?,?,'auth.login','user',?)`).run(randomUUID(), userId, userId);
    return this.tokenResponse(userId, refreshToken, sessionId);
  }

  private tokenResponse(userId: string, refreshToken: string, sessionId: string) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: userId, sid: sessionId, jti: randomUUID(), iat: now,
      exp: now + ACCESS_SECONDS, iss: 'alaber-api', aud: 'alaber-app' })).toString('base64url');
    const signature = createHmac('sha256', this.secret()).update(`${header}.${payload}`).digest('base64url');
    return { accessToken: `${header}.${payload}.${signature}`, refreshToken, tokenType: 'Bearer', expiresIn: ACCESS_SECONDS };
  }

  private insertSession(id: string, userId: string, token: string, familyId: string) {
    this.store.database.prepare(`INSERT INTO refresh_sessions(id,user_id,token_hash,expires_at,family_id)
      VALUES(?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 days'),?)`)
      .run(id,userId,this.tokenHash(token),familyId);
  }

  private tokenHash(token: string): string { return createHmac('sha256', this.secret()).update(token).digest('hex'); }
  private secret(): string {
    const secret = process.env.AUTH_JWT_SECRET;
    if (!secret || Buffer.byteLength(secret) < 32) throw new Error('AUTH_JWT_SECRET must be set to at least 32 bytes');
    return secret;
  }
}
