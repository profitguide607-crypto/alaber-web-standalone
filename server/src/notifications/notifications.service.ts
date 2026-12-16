import { BadRequestException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DatabaseService } from '../database.service';
import { logError } from '../common/privacy-logger';

type NotificationInput = {
  companyId: string;
  recipientUserId: string;
  type: string;
  entityType: string;
  entityId: string;
  titleAr: string;
  titleEn: string;
  bodyAr: string;
  bodyEn: string;
  actionPath?: string;
  dedupeKey: string;
  expiresAt?: string;
};

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(private readonly store: DatabaseService) {}
  private get db() { return this.store.database; }
  onModuleInit() { this.timer = setInterval(() => { try { this.drain(); } catch { logError('Notification outbox drain failed'); } }, 5000); this.timer.unref(); }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }
  enqueue(input: NotificationInput, eventKey: string) {
    this.db.prepare(`INSERT OR IGNORE INTO notification_outbox(id,company_id,event_key,recipient_user_id,payload_json) VALUES(?,?,?,?,?)`).run(randomUUID(), input.companyId, eventKey, input.recipientUserId, JSON.stringify(input));
    return { companyId: input.companyId, eventKey };
  }
  enqueueForPermission(input: Omit<NotificationInput, 'recipientUserId'>, permission: string, eventKey: string) {
    this.db.prepare(`INSERT OR IGNORE INTO notification_outbox(id,company_id,event_key,permission,payload_json) VALUES(?,?,?,?,?)`).run(randomUUID(), input.companyId, eventKey, permission, JSON.stringify(input));
    return { companyId: input.companyId, eventKey };
  }
  drain(limit = 100) {
    const rows = this.db.prepare(`SELECT id,permission,payload_json FROM notification_outbox WHERE status IN ('pending','failed') AND available_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now') ORDER BY created_at,id LIMIT ?`).all(limit) as Array<{id:string;permission:string|null;payload_json:string}>;
    for (const row of rows) {
      const claimed = this.db.prepare(`UPDATE notification_outbox SET status='processing',attempts=attempts+1 WHERE id=? AND status IN ('pending','failed')`).run(row.id);
      if (!Number(claimed.changes)) continue;
      try { const payload = JSON.parse(row.payload_json) as NotificationInput; if (row.permission) this.createForPermission(payload as Omit<NotificationInput,'recipientUserId'>, row.permission); else this.create(payload); this.db.prepare(`UPDATE notification_outbox SET status='processed',processed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),last_error=NULL WHERE id=?`).run(row.id); }
      catch { this.db.prepare(`UPDATE notification_outbox SET status='failed',last_error=?,available_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+30 seconds') WHERE id=?`).run('NOTIFICATION_DELIVERY_FAILED', row.id); }
    }
    return rows.length;
  }

  create(input: NotificationInput) {
    const id = randomUUID();
    const result = this.db.prepare(`INSERT OR IGNORE INTO notifications(
      id,company_id,recipient_user_id,type,entity_type,entity_id,title_ar,title_en,body_ar,body_en,action_path,dedupe_key,expires_at
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      id, input.companyId, input.recipientUserId, input.type, input.entityType, input.entityId,
      input.titleAr.trim(), input.titleEn.trim(), input.bodyAr.trim(), input.bodyEn.trim(),
      input.actionPath ?? null, input.dedupeKey.trim(), input.expiresAt ?? null,
    );
    if (Number(result.changes) === 0) {
      return this.db.prepare('SELECT * FROM notifications WHERE company_id=? AND recipient_user_id=? AND dedupe_key=?')
        .get(input.companyId, input.recipientUserId, input.dedupeKey);
    }
    return this.db.prepare('SELECT * FROM notifications WHERE id=?').get(id);
  }

  createForPermission(input: Omit<NotificationInput, 'recipientUserId'>, permission: string) {
    const recipients = this.db.prepare(`SELECT DISTINCT a.user_id
      FROM user_company_access a
      JOIN user_company_roles ur ON ur.user_id=a.user_id AND ur.company_id=a.company_id
      JOIN role_permissions rp ON rp.role_id=ur.role_id
      JOIN permissions p ON p.id=rp.permission_id AND p.code=?
      JOIN users u ON u.id=a.user_id AND u.status='active'
      WHERE a.company_id=?`).all(permission, input.companyId) as Array<{ user_id: string }>;
    return recipients.map(({ user_id }) => this.create({ ...input, recipientUserId: user_id }));
  }

  list(userId: string, companyId: string, status?: string) {
    if (status && !['unread','read','resolved','expired'].includes(status)) {
      throw new BadRequestException('Unsupported notification status');
    }
    this.expireDue(userId, companyId);
    return this.db.prepare(`SELECT id,company_id,type,entity_type,entity_id,title_ar,title_en,body_ar,body_en,action_path,status,created_at,read_at,resolved_at,expires_at
      FROM notifications WHERE recipient_user_id=? AND company_id=? AND (? IS NULL OR status=?)
      ORDER BY CASE status WHEN 'unread' THEN 0 WHEN 'read' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END,created_at DESC,id DESC LIMIT 100`)
      .all(userId, companyId, status ?? null, status ?? null);
  }

  unreadCount(userId: string, companyId: string) {
    this.expireDue(userId, companyId);
    return this.db.prepare(`SELECT count(*) AS count FROM notifications
      WHERE recipient_user_id=? AND company_id=? AND status='unread'`).get(userId, companyId);
  }

  markRead(userId: string, companyId: string, id: string) {
    const result = this.db.prepare(`UPDATE notifications SET status='read',read_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=? AND company_id=? AND recipient_user_id=? AND status='unread'`).run(id, companyId, userId);
    if (Number(result.changes) !== 1) this.assertOwned(id, companyId, userId);
    return this.db.prepare('SELECT * FROM notifications WHERE id=?').get(id);
  }

  resolve(userId: string, companyId: string, id: string) {
    const result = this.db.prepare(`UPDATE notifications SET status='resolved',read_at=COALESCE(read_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')),resolved_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE id=? AND company_id=? AND recipient_user_id=? AND status IN ('unread','read')`).run(id, companyId, userId);
    if (Number(result.changes) !== 1) this.assertOwned(id, companyId, userId);
    return this.db.prepare('SELECT * FROM notifications WHERE id=?').get(id);
  }

  private expireDue(userId: string, companyId: string) {
    this.db.prepare(`UPDATE notifications SET status='expired',read_at=COALESCE(read_at,strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      WHERE recipient_user_id=? AND company_id=? AND status IN ('unread','read') AND expires_at IS NOT NULL AND expires_at<=strftime('%Y-%m-%dT%H:%M:%fZ','now')`).run(userId, companyId);
  }

  private assertOwned(id: string, companyId: string, userId: string) {
    const row = this.db.prepare('SELECT id FROM notifications WHERE id=? AND company_id=? AND recipient_user_id=?').get(id, companyId, userId);
    if (!row) throw new NotFoundException('Notification not found');
  }
}
