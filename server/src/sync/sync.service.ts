import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { SyncOperationDto, SyncPullQueryDto, SyncResolveDto } from './sync.dto';
import { SyncDomainApplier } from './sync-domain-applier';
import { atomicSyncCommit } from './sync-atomic-commit';

@Injectable()
export class SyncService {
  private static readonly LOCK_LEASE_SECONDS = 30;
  private static readonly LOCK_WAIT_MS = 5_000;

  constructor(
    private readonly database: DatabaseService,
    private readonly domains: SyncDomainApplier,
  ) {}

  async push(userId: string, deviceId: string, operations: SyncOperationDto[]) {
    if (operations.some(operation => operation.entityType === 'assistant_message')) {
      throw new BadRequestException('assistant_message_explicit_send_required');
    }
    const device = this.registeredDevice(userId, deviceId);
    const accepted: unknown[] = [];
    const conflicts: unknown[] = [];
    for (const operation of operations) {
      // Addresses belong to the authenticated user, never to a company feed.
      const companyId = operation.entityType === 'address' ? null : this.companyId(operation.payload);
      if (operation.entityType !== 'address' &&
          (!companyId || !device.company_id || companyId !== device.company_id)) {
        throw new ForbiddenException('Sync operation is outside the registered device company');
      }
      // Legacy address outbox records have no canonical endpoint. Reject them
      // before acquiring a lease so concurrent retries cannot surface as a
      // database/atomic-transaction 500 instead of the stable policy error.
      if (operation.entityType === 'address') {
        throw new BadRequestException('address_outbox_requires_canonical_endpoint_and_legacy_review');
      }
      const previous = this.database.database.prepare(
        'SELECT request_hash,result_json FROM sync_push_idempotency WHERE user_id=? AND device_id=? AND operation_id=?',
      ).get(userId, deviceId, operation.operationId) as { request_hash: string; result_json: string } | undefined;
      if (previous) {
        if (previous.request_hash !== operation.requestHash) throw new ConflictException('operation_id was reused with a different payload');
        const previousResult = JSON.parse(previous.result_json) as { status?: string };
        if (previousResult.status === 'conflict') conflicts.push(previousResult); else accepted.push(previousResult);
        continue;
      }
      const requestedVersion = operation.version;
      if (typeof requestedVersion !== 'number' || !Number.isSafeInteger(requestedVersion) || requestedVersion < 1) {
        throw new BadRequestException('Sync operation version must be a positive integer');
      }

      const scopeKey = this.lockScope(userId, companyId, operation.entityType);
      const ownerToken = await this.acquireEntityLock(scopeKey, operation.entityType, operation.entityId);
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      try {
        // This second lookup is mandatory: the first one is only a fast path and
        // another process may have completed this operation while we waited.
        const lockedPrevious = this.database.database.prepare(
          'SELECT request_hash,result_json FROM sync_push_idempotency WHERE user_id=? AND device_id=? AND operation_id=?',
        ).get(userId, deviceId, operation.operationId) as { request_hash: string; result_json: string } | undefined;
        if (lockedPrevious) {
          if (lockedPrevious.request_hash !== operation.requestHash) throw new ConflictException('operation_id was reused with a different payload');
          const previousResult = JSON.parse(lockedPrevious.result_json) as { status?: string };
          if (previousResult.status === 'conflict') conflicts.push(previousResult); else accepted.push(previousResult);
          continue;
        }

        if (!this.domains.canApplyAtomically(operation)) {
          throw new BadRequestException('sync_async_domain_requires_canonical_endpoint');
        }
        // Read only under the entity lease. Audited synchronous domain services
        // retain their transaction calls, nested by the atomic integration seam.
        const latest = this.latestEvent(userId, operation, companyId);
        const expectedVersion = (latest?.version ?? 0) + 1;
        if (requestedVersion !== expectedVersion) {
          const conflict = {
            operationId: operation.operationId,
            status: 'conflict',
            entityType: operation.entityType,
            entityId: operation.entityId,
            remoteVersion: latest?.version ?? 0,
            remote: latest ? {
              entityType: latest.entity_type,
              entityId: latest.entity_id,
              version: latest.version,
              payload: JSON.parse(latest.payload_json),
              deleted: latest.deleted === 1,
              updatedAt: latest.created_at,
            } : null,
          };
          this.database.database.prepare(
            'INSERT INTO sync_push_idempotency(user_id,device_id,operation_id,request_hash,result_json,company_id) VALUES(?,?,?,?,?,?)',
          ).run(userId, deviceId, operation.operationId, operation.requestHash, JSON.stringify(conflict), companyId);
          conflicts.push(conflict);
          continue;
        }

        heartbeat = setInterval(() => {
          try {
            this.database.database.prepare(
              `UPDATE sync_entity_locks SET lease_until=CAST(strftime('%s','now') AS INTEGER)+?
               WHERE scope_key=? AND entity_type=? AND entity_id=? AND owner_token=?`,
            ).run(SyncService.LOCK_LEASE_SECONDS, scopeKey, operation.entityType, operation.entityId, ownerToken);
          } catch {
            // The domain operation will report any real database failure.
          }
        }, Math.floor(SyncService.LOCK_LEASE_SECONDS * 1000 / 3));

        const event = atomicSyncCommit(this.database.database,
          () => this.domains.apply(userId, operation), (domainResult) => {
            const version = expectedVersion;
            const event = {
              operationId: operation.operationId,
              status: 'accepted',
              applied: true,
              entityType: operation.entityType,
              entityId: operation.entityId,
              version,
              result: domainResult,
            };
            this.database.database.prepare(
              `INSERT INTO sync_events(event_id,entity_type,entity_id,version,payload_json,deleted,actor_user_id,device_id,company_id)
               VALUES(?,?,?,?,?,?,?,?,?)`,
            ).run(randomUUID(), operation.entityType, operation.entityId, version,
              JSON.stringify(operation.entityType === 'order' ? domainResult : operation.payload),
              operation.operation === 'delete' ? 1 : 0, userId, deviceId, companyId);
            this.database.database.prepare(
              'INSERT INTO sync_push_idempotency(user_id,device_id,operation_id,request_hash,result_json,company_id) VALUES(?,?,?,?,?,?)',
            ).run(userId, deviceId, operation.operationId, operation.requestHash, JSON.stringify(event), companyId);
            return event;
          });
        accepted.push(event);
      } finally {
        if (heartbeat) clearInterval(heartbeat);
        this.releaseEntityLock(scopeKey, operation.entityType, operation.entityId, ownerToken);
      }
    }
    return { deviceId, accepted, conflicts };
  }

  private latestEvent(userId: string, operation: SyncOperationDto, companyId: string | null): {
    version: number; entity_type: string; entity_id: string; payload_json: string; deleted: number; created_at: string;
  } | undefined {
    return (operation.entityType === 'address'
      ? this.database.database.prepare(
        `SELECT version,entity_type,entity_id,payload_json,deleted,created_at FROM sync_events
         WHERE entity_type=? AND entity_id=? AND actor_user_id=? ORDER BY version DESC LIMIT 1`,
      ).get(operation.entityType, operation.entityId, userId)
      : this.database.database.prepare(
        `SELECT version,entity_type,entity_id,payload_json,deleted,created_at FROM sync_events WHERE entity_type=? AND entity_id=?
         AND company_id=? AND (entity_type!='cart_line' OR actor_user_id=?) ORDER BY version DESC LIMIT 1`,
      ).get(operation.entityType, operation.entityId, companyId, userId)) as {
      version: number; entity_type: string; entity_id: string; payload_json: string; deleted: number; created_at: string;
    } | undefined;
  }

  private lockScope(userId: string, companyId: string | null, entityType: string): string {
    if (entityType === 'address' || !companyId) return `user:${userId}`;
    return `company:${companyId}`;
  }

  private async acquireEntityLock(scopeKey: string, entityType: string, entityId: string): Promise<string> {
    const ownerToken = randomUUID();
    const deadline = Date.now() + SyncService.LOCK_WAIT_MS;
    do {
      const result = this.database.database.prepare(
        `INSERT INTO sync_entity_locks(scope_key,entity_type,entity_id,owner_token,lease_until)
         VALUES(?,?,?, ?, CAST(strftime('%s','now') AS INTEGER)+?)
         ON CONFLICT(scope_key,entity_type,entity_id) DO UPDATE SET owner_token=excluded.owner_token,
           lease_until=excluded.lease_until, acquired_at=excluded.acquired_at
         WHERE sync_entity_locks.lease_until <= CAST(strftime('%s','now') AS INTEGER)`,
      ).run(scopeKey, entityType, entityId, ownerToken, SyncService.LOCK_LEASE_SECONDS);
      if (Number(result.changes) === 1) return ownerToken;
      if (Date.now() >= deadline) break;
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    } while (Date.now() < deadline);
    throw new ConflictException('Another sync operation is currently applying this entity; retry');
  }

  private releaseEntityLock(scopeKey: string, entityType: string, entityId: string, ownerToken: string): void {
    this.database.database.prepare(
      'DELETE FROM sync_entity_locks WHERE scope_key=? AND entity_type=? AND entity_id=? AND owner_token=?',
    ).run(scopeKey, entityType, entityId, ownerToken);
  }

  pull(userId: string, query: SyncPullQueryDto) {
    const deviceId = query.deviceId?.trim();
    if (!deviceId) throw new BadRequestException('Sync pull requires a registered deviceId');
    const rawCursor = query.cursor ?? '0';
    const limit = query.limit ?? 100;
    if (!/^(0|[1-9][0-9]{0,15})$/.test(rawCursor) ||
        !Number.isSafeInteger(Number(rawCursor)) || !Number.isInteger(limit) || limit < 1 || limit > 500) {
      throw new BadRequestException('sync_pull_cursor_or_limit_invalid');
    }
    const device = this.registeredDevice(userId, deviceId);
    const companyPermissions = this.database.database.prepare(`SELECT DISTINCT a.company_id,p.code
      FROM user_company_access a JOIN users u ON u.id=a.user_id AND u.status='active'
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
      JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id
      WHERE a.user_id=? AND (? IS NULL OR a.company_id=?)`).all(userId, device.company_id, device.company_id) as
      Array<{company_id:string;code:string}>;
    const permitted = new Map<string, Set<string>>();
    for (const row of companyPermissions) {
      const set = permitted.get(row.code) ?? new Set<string>();
      set.add(row.company_id);
      permitted.set(row.code, set);
    }
    const branches: string[] = [];
    const params: Array<string|number> = [];
    const userOnly = (types: string[]) => {
      branches.push(`(entity_type IN (${types.map(() => '?').join(',')}) AND actor_user_id=?)`);
      params.push(...types, userId);
    };
    const companyTypes = (types: string[], permission: string) => {
      const companies = [...(permitted.get(permission) ?? [])];
      if (!companies.length) return;
      branches.push(`(entity_type IN (${types.map(() => '?').join(',')}) AND company_id IN (${companies.map(() => '?').join(',')}))`);
      params.push(...types, ...companies);
    };
    const ownCompanyTypes = (types: string[], permission: string) => {
      const companies = [...(permitted.get(permission) ?? [])];
      if (!companies.length) return;
      branches.push(`(entity_type IN (${types.map(() => '?').join(',')}) AND company_id IN (${companies.map(() => '?').join(',')}) AND actor_user_id=?)`);
      params.push(...types, ...companies, userId);
    };
    userOnly(['address']);
    if (device.company_id) {
      branches.push('(entity_type=? AND actor_user_id=? AND company_id=?)');
      params.push('cart_line', userId, device.company_id);
    }
    companyTypes(['order'], 'orders:read:any');
    ownCompanyTypes(['order'], 'orders:read');
    companyTypes(['inventory_receipt', 'inventory_adjustment', 'warehouse'], 'inventory:write');
    companyTypes(['payment_receipt', 'receipt', 'manual_sales_invoice', 'company_currency', 'exchange_rate'], 'accounting:read');
    companyTypes(['supplier_payment', 'purchase_receipt', 'purchase_operation'], 'purchasing:write');
    companyTypes(['bank_account'], 'payments:write');
    companyTypes(['company_profile'], 'companies:manage');
    companyTypes(['admin_category', 'admin_product', 'admin_price', 'admin_image'], 'catalog:read');
    companyTypes(['cost_center', 'cost_assignment', 'cost_access'], 'accounting:read');
    companyTypes(['connect_config'], 'companies:manage');
    if (!branches.length) throw new ForbiddenException('No read permission is available for this sync device');
    const cursor = Number(rawCursor);
    const rows = this.database.database.prepare(
      `SELECT sequence,event_id,entity_type,entity_id,version,payload_json,deleted,actor_user_id,created_at
       FROM sync_events
       WHERE sequence>? AND (${branches.join(' OR ')})
       ORDER BY sequence LIMIT ?`,
    ).all(cursor, ...params, limit) as Array<Record<string, unknown>>;
    return {
      cursor: rows.length ? String(rows[rows.length - 1].sequence) : query.cursor ?? '0',
      hasMore: rows.length === limit,
      entities: rows.map((row) => ({
        sequence: row.sequence,
        eventId: row.event_id,
        entityType: row.entity_type,
        entityId: row.entity_id,
        version: row.version,
        payload: JSON.parse(String(row.payload_json)),
        deleted: row.deleted === 1,
        updatedAt: row.created_at,
      })),
      userId,
    };
  }

  private registeredDevice(userId: string, deviceId: string): {
    company_id: string | null;
    registered_by: string;
    status: string;
    coordinator_company_id: string | null;
  } {
    const devices = this.database.database.prepare(`SELECT d.company_id,d.registered_by,d.status,
        c.company_id AS coordinator_company_id
      FROM program_devices d JOIN program_coordinators c ON c.program_id=d.program_id
      WHERE d.device_id=? AND d.status='active'`).all(deviceId) as Array<{
        company_id: string | null;
        registered_by: string;
        status: string;
        coordinator_company_id: string | null;
      }>;
    if (devices.length !== 1) {
      throw new ForbiddenException('Sync device is not registered or is ambiguous');
    }
    const device = devices[0];
    if (device.status !== 'active' || device.coordinator_company_id !== device.company_id) {
      throw new ForbiddenException('Sync device is not registered for an owned company');
    }
    if (!device.company_id && device.registered_by !== userId) {
      throw new ForbiddenException('Sync device is not owned by this user');
    }
    if (device.company_id && !this.database.database.prepare(
      'SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?',
    ).get(userId, device.company_id)) {
      throw new ForbiddenException('Sync device belongs to a company outside the user scope');
    }
    return device;
  }

  resolve(userId: string, body: SyncResolveDto) {
    const matches = this.database.database.prepare(
      `SELECT operation_id,device_id,company_id,result_json FROM sync_push_idempotency
       WHERE operation_id=? AND user_id=? AND (? IS NULL OR device_id=?) LIMIT 2`,
    ).all(body.conflictId, userId, body.deviceId ?? null, body.deviceId ?? null) as Array<{
      operation_id: string; device_id: string; company_id: string | null; result_json: string;
    }>;
    if (!matches.length) throw new NotFoundException('Sync conflict not found');
    if (matches.length !== 1) throw new ConflictException('sync_conflict_device_required');
    const conflict = matches[0];
    const device = this.registeredDevice(userId, conflict.device_id);
    if (conflict.company_id !== null && conflict.company_id !== device.company_id) {
      throw new ForbiddenException('sync_conflict_company_mismatch');
    }
    let result: { status?: string };
    try { result = JSON.parse(conflict.result_json); }
    catch { throw new ConflictException('sync_conflict_record_invalid'); }
    if (!result || result.status !== 'conflict') throw new ConflictException('sync_operation_is_not_conflicted');
    // The historic table key is global. Namespace new metadata without altering
    // applied migrations or deleting/claiming another account's legacy rows.
    const key = 'scoped:v2:' + createHash('sha256').update(JSON.stringify([
      userId, conflict.device_id, conflict.company_id, conflict.operation_id,
    ])).digest('hex');
    const saved = this.database.database.prepare(
      `INSERT INTO sync_conflict_resolutions(conflict_id,user_id,resolution,company_id) VALUES(?,?,?,?)
       ON CONFLICT(conflict_id) DO UPDATE SET resolution=excluded.resolution,resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE sync_conflict_resolutions.user_id=excluded.user_id
       AND sync_conflict_resolutions.company_id IS excluded.company_id`,
    ).run(key, userId, body.resolution, conflict.company_id);
    if (Number(saved.changes) !== 1) throw new ConflictException('sync_conflict_resolution_scope_mismatch');
    return { conflictId: body.conflictId, resolution: body.resolution, status: 'recorded' };
  }

  private companyId(payload: Record<string, unknown>): string | null {
    const value = payload.companyId ?? payload.company_id;
    return typeof value === 'string' && value.trim() ? value.trim() : null;
  }
}
