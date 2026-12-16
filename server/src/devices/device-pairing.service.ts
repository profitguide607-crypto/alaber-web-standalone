import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { DeviceService } from './device.service';

type Ticket = { id: string; program_id: string; company_id: string; target_user_id: string; role: string; created_by: string; expires_at: string; consumed_at: string|null; revoked_at: string|null };
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

@Injectable()
export class DevicePairingService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService,
    private readonly devices: DeviceService) {}
  private get db() { return this.store.database; }
  private member(user: string, company: string) {
    if (!this.db.prepare(`SELECT 1 AS ok FROM users u JOIN user_company_access a ON a.user_id=u.id
      WHERE u.id=? AND u.status='active' AND a.company_id=?`).get(user,company)) {
      throw new ForbiddenException('pairing_account_company_mismatch');
    }
  }
  create(actor: string, input: { programId: string; companyId: string; targetUserId: string; role: string }) {
    if (!['terminal','customer_web','employee_web'].includes(input.role)) throw new BadRequestException('pairing_role_invalid');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.accounting.assertCompanyPermission(actor,input.companyId,'companies:manage');
      this.accounting.assertCompanyPermission(actor,input.companyId,'users:manage');
      this.member(input.targetUserId,input.companyId);
      const main = this.db.prepare(`SELECT c.main_device_id FROM program_coordinators c JOIN program_devices d
        ON d.program_id=c.program_id AND d.device_id=c.main_device_id WHERE c.program_id=? AND c.company_id=?
        AND d.role='main_server' AND d.status='active' AND d.company_id=c.company_id`).get(input.programId,input.companyId);
      if (!main) throw new ConflictException('pairing_main_server_required');
      const now = new Date().toISOString();
      this.db.prepare('DELETE FROM device_pairing_tickets WHERE expires_at<? AND consumed_at IS NULL').run(now);
      const active = this.db.prepare(`SELECT count(*) AS n FROM device_pairing_tickets
        WHERE company_id=? AND created_by=? AND expires_at>? AND consumed_at IS NULL AND revoked_at IS NULL`).get(input.companyId,actor,now) as { n: number };
      if (active.n >= 10) throw new ConflictException('pairing_ticket_limit');
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now()+5*60_000).toISOString();
      const id = randomUUID();
      this.db.prepare(`INSERT INTO device_pairing_tickets(id,token_hash,program_id,company_id,target_user_id,role,created_by,expires_at)
        VALUES(?,?,?,?,?,?,?,?)`).run(id,hash(token),input.programId,input.companyId,input.targetUserId,input.role,actor,expiresAt);
      this.audit(actor,'device.pairing.created',id,{companyId:input.companyId,targetUserId:input.targetUserId});
      this.db.exec('COMMIT');
      return { ticketId:id, token, expiresAt, companyId:input.companyId, programId:input.programId, role:input.role };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  claim(actor: string, input: { token: string; deviceId: string }) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(input.token) || !/^[A-Za-z0-9:._-]{2,160}$/.test(input.deviceId)) {
      throw new BadRequestException('pairing_claim_invalid');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ticket = this.db.prepare('SELECT * FROM device_pairing_tickets WHERE token_hash=?').get(hash(input.token)) as Ticket|undefined;
      if (!ticket || ticket.target_user_id!==actor || ticket.consumed_at || ticket.revoked_at || ticket.expires_at<=new Date().toISOString()) {
        throw new ForbiddenException('pairing_ticket_expired_or_invalid');
      }
      this.member(actor,ticket.company_id);
      this.member(ticket.created_by,ticket.company_id);
      // Recheck issuer authority; an old invitation cannot outlive a revoked admin.
      this.accounting.assertCompanyPermission(ticket.created_by,ticket.company_id,'users:manage');
      if (this.db.prepare('SELECT 1 AS n FROM program_devices WHERE device_id=?').get(input.deviceId)) {
        throw new ConflictException('pairing_device_identity_already_registered');
      }
      const device = this.devices.register(ticket.created_by,{programId:ticket.program_id,companyId:ticket.company_id,
        deviceId:input.deviceId,role:ticket.role});
      const credential = randomBytes(32).toString('base64url');
      this.db.prepare(`INSERT INTO paired_device_credentials(program_id,device_id,user_id,company_id,token_hash,created_by)
        VALUES(?,?,?,?,?,?)`).run(ticket.program_id,input.deviceId,actor,ticket.company_id,hash(credential),ticket.created_by);
      this.db.prepare("UPDATE device_pairing_tickets SET consumed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?").run(ticket.id);
      this.audit(actor,'device.pairing.claimed',input.deviceId,{companyId:ticket.company_id,programId:ticket.program_id});
      this.db.exec('COMMIT');
      // Neither code nor claim grants a role/permission to the human account.
      return {device,deviceToken:credential,userId:actor,companyId:ticket.company_id,programId:ticket.program_id,deviceId:input.deviceId};
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  verify(actor: string, program: string, device: string, token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new ForbiddenException('paired_device_required');
    const row = this.db.prepare(`SELECT p.company_id FROM paired_device_credentials p
      JOIN program_devices d ON d.program_id=p.program_id AND d.device_id=p.device_id
      JOIN program_coordinators c ON c.program_id=d.program_id
      WHERE p.program_id=? AND p.device_id=? AND p.user_id=? AND p.token_hash=? AND p.revoked_at IS NULL
      AND d.status='active' AND p.company_id=d.company_id AND c.company_id=d.company_id
      AND d.main_device_id=c.main_device_id`).get(program,device,actor,hash(token)) as {company_id:string}|undefined;
    if (!row) throw new ForbiddenException('paired_device_required');
    this.member(actor,row.company_id);
    return row.company_id;
  }
  revoke(actor: string, program: string, device: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row = this.db.prepare('SELECT company_id FROM paired_device_credentials WHERE program_id=? AND device_id=?')
        .get(program,device) as {company_id:string}|undefined;
      if (!row) throw new NotFoundException('paired_device_not_found');
      this.accounting.assertCompanyPermission(actor,row.company_id,'companies:manage');
      this.accounting.assertCompanyPermission(actor,row.company_id,'users:manage');
      this.db.prepare("UPDATE paired_device_credentials SET revoked_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE program_id=? AND device_id=? AND company_id=?")
        .run(program,device,row.company_id);
      const changed = this.db.prepare("UPDATE program_devices SET status='revoked' WHERE program_id=? AND device_id=? AND company_id=?")
        .run(program,device,row.company_id);
      if (!changed.changes) throw new ConflictException('paired_device_company_mismatch');
      this.audit(actor,'device.pairing.revoked',device,{programId:program,companyId:row.company_id});
      this.db.exec('COMMIT'); return {revoked:true};
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }
  private audit(actor:string, action:string, device:string, metadata:object) {
    this.db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,?,'device',?,?)`).run(randomUUID(),actor,action,device,JSON.stringify(metadata));
  }
}
