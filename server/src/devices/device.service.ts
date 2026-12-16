import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { CoordinatorConfigDto, DeviceHeartbeatDto, RegisterDeviceDto } from './device.dto';

@Injectable()
export class DeviceService {
  constructor(private readonly database: DatabaseService, private readonly accounting: AccountingService) {}
  private get db() { return this.database.database; }

  register(userId: string, input: RegisterDeviceDto) {
    // Also runs within the pairing claim's transaction; do not commit it here.
    this.db.exec('SAVEPOINT device_registration');
    try {
      const result = this.registerDevice(userId, input);
      this.db.exec('RELEASE SAVEPOINT device_registration');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK TO SAVEPOINT device_registration');
      this.db.exec('RELEASE SAVEPOINT device_registration');
      throw error;
    }
  }

  private registerDevice(userId: string, input: RegisterDeviceDto) {
    const programId = input.programId.trim();
    const deviceId = input.deviceId.trim();
    if (!input.companyId?.trim()) throw new BadRequestException('companyId is required for device ownership');
    this.accounting.assertCompanyPermission(userId, input.companyId.trim(), 'companies:manage');
    if (input.role === 'main_server') {
      const existing = this.db.prepare('SELECT main_device_id,company_id FROM program_coordinators WHERE program_id=?').get(programId) as { main_device_id?: string;company_id?:string|null } | undefined;
    if (existing && existing.main_device_id !== deviceId) throw new ConflictException('Program already has a different main server');
    if (existing?.company_id && existing.company_id !== input.companyId.trim()) throw new ConflictException('Program belongs to another company');
    this.db.prepare(`INSERT INTO program_coordinators(program_id,main_device_id,company_id,updated_by)
      VALUES(?,?,?,?) ON CONFLICT(program_id) DO UPDATE SET main_device_id=excluded.main_device_id,company_id=excluded.company_id,updated_by=excluded.updated_by,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(programId, deviceId, input.companyId.trim(), userId);
    } else {
      const coordinator = this.db.prepare('SELECT main_device_id,company_id FROM program_coordinators WHERE program_id=?').get(programId) as { main_device_id: string;company_id:string|null } | undefined;
      if (!coordinator) throw new ConflictException('Register the main server before terminals');
      if (coordinator.company_id !== input.companyId.trim()) throw new ConflictException('Device company does not match the program coordinator');
      input.mainDeviceId ??= coordinator.main_device_id;
    }
    this.db.prepare(`INSERT INTO program_devices(program_id,device_id,role,main_device_id,company_id,registered_by)
      VALUES(?,?,?,?,?,?) ON CONFLICT(program_id,device_id) DO UPDATE SET role=excluded.role,
      main_device_id=excluded.main_device_id,company_id=excluded.company_id,status='active',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')`)
      .run(programId, deviceId, input.role, input.mainDeviceId ?? null, input.companyId ?? null, userId);
    return this.get(programId, deviceId);
  }

  heartbeat(userId: string, input: DeviceHeartbeatDto) {
    const device = this.db.prepare(`SELECT d.company_id,d.main_device_id,c.main_device_id AS coordinator_device,c.company_id AS coordinator_company
      FROM program_devices d JOIN program_coordinators c ON c.program_id=d.program_id
      WHERE d.program_id=? AND d.device_id=? AND d.status='active'`).get(input.programId.trim(), input.deviceId.trim()) as
      {company_id:string|null;main_device_id:string|null;coordinator_device:string;coordinator_company:string|null}|undefined;
    if (!device || !device.company_id || device.company_id !== device.coordinator_company || (device.main_device_id ?? device.coordinator_device) !== device.coordinator_device)
      throw new NotFoundException('Active device is not registered for an owned company');
    this.accounting.assertCompanyPermission(userId, device.company_id, 'companies:manage');
    this.db.prepare(`UPDATE program_devices SET last_seen_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      last_seen_link=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE program_id=? AND device_id=? AND status='active' AND company_id=?`).run(input.link?.trim() || 'automatic', input.programId.trim(), input.deviceId.trim(), device.company_id);
    return this.get(input.programId, input.deviceId);
  }

  configure(userId: string, input: CoordinatorConfigDto) {
    if (input.cloudConfigJson) {
      try { JSON.parse(input.cloudConfigJson); } catch { throw new BadRequestException('cloudConfigJson must be valid JSON'); }
    }
    const coordinator = this.db.prepare('SELECT main_device_id,company_id FROM program_coordinators WHERE program_id=?').get(input.programId) as { main_device_id: string;company_id:string|null } | undefined;
    if (!coordinator || !coordinator.company_id || coordinator.main_device_id !== input.mainDeviceId) throw new ConflictException('Only the registered main server may own cloud configuration');
    this.accounting.assertCompanyPermission(userId, coordinator.company_id, 'companies:manage');
    this.db.prepare(`UPDATE program_coordinators SET cloud_api_base_url=?,cloud_config_json=?,config_revision=config_revision+1,
      updated_by=?,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE program_id=?`)
      .run(input.cloudApiBaseUrl?.trim() || null, input.cloudConfigJson || '{}', userId, input.programId.trim());
    return this.coordinator(userId, input.programId);
  }

  list(userId: string, programId: string) {
    this.accounting.assertGlobalPermission(userId, 'companies:manage');
    return this.db.prepare(`SELECT program_id AS programId,device_id AS deviceId,role,status,main_device_id AS mainDeviceId,
      company_id AS companyId,last_seen_at AS lastSeenAt,last_seen_link AS lastSeenLink,config_revision AS configRevision
      FROM program_devices WHERE program_id=? ORDER BY created_at`).all(programId.trim());
  }

  coordinator(userId: string, programId: string) {
    const row = this.db.prepare(`SELECT program_id AS programId,main_device_id AS mainDeviceId,company_id,cloud_api_base_url AS cloudApiBaseUrl,
      config_revision AS configRevision,updated_at AS updatedAt FROM program_coordinators WHERE program_id=?`).get(programId.trim()) as {company_id:string|null}|undefined;
    if (!row) throw new NotFoundException('Program coordinator not found');
    if (!row.company_id) throw new NotFoundException('Program coordinator is not company-owned');
    this.accounting.assertCompanyPermission(userId, row.company_id, 'companies:manage');
    const { company_id: _companyId, ...response } = row as Record<string, unknown> & { company_id: string|null };
    return response;
  }

  private get(programId: string, deviceId: string) {
    const row = this.db.prepare(`SELECT program_id AS programId,device_id AS deviceId,role,status,main_device_id AS mainDeviceId,
      company_id AS companyId,last_seen_at AS lastSeenAt,last_seen_link AS lastSeenLink,config_revision AS configRevision
      FROM program_devices WHERE program_id=? AND device_id=?`).get(programId.trim(), deviceId.trim());
    if (!row) throw new NotFoundException('Device not found');
    return row;
  }
}
