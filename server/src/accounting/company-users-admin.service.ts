import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { activeCompanyManagers, nativeCompanyRoles } from './native-company-role';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';

const ASSIGNABLE_ROLE_CODES = ['assistant_user', 'chat_user', 'customer', 'catalog_manager', 'order_manager', 'accountant', 'inventory_manager', 'credit_manager'] as const;
type MutationAction = 'company.membership_grant' | 'company.access_revoke' | 'identity.role_grant' | 'identity.role_revoke';

class MutationRejection extends Error {
  constructor(readonly result: string, readonly exception: Error) {
    super(exception.message);
  }
}

@Injectable()
export class CompanyUsersAdminService {
  constructor(private readonly store: DatabaseService, private readonly accounting: AccountingService) {}

  private get db() { return this.store.database; }

  private reject(result: string, exception: Error): never {
    throw new MutationRejection(result, exception);
  }

  private mutate<T>(actorId: string, companyId: string, targetUserId: string, action: MutationAction,
    roleCode: string | undefined, operation: () => T): T {
    let transactionStarted = false;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      transactionStarted = true;
      this.accounting.assertCompanyPermission(actorId, companyId, 'companies:manage');
      this.accounting.assertCompanyPermission(actorId, companyId, 'users:manage');
      const result = operation();
      this.db.exec('COMMIT');
      transactionStarted = false;
      return result;
    } catch (error) {
      if (transactionStarted) this.db.exec('ROLLBACK');
      const rejection = error instanceof MutationRejection ? error : undefined;
      const result = rejection?.result ?? (error instanceof ForbiddenException ? 'actor_not_authorized' : 'mutation_failed');
      const metadata: Record<string, unknown> = { companyId, targetUserId, result };
      if (roleCode !== undefined) metadata.roleCode = roleCode;
      this.accounting.audit(actorId, `${action}_denied`, targetUserId ? 'user' : 'company', targetUserId || companyId, metadata);
      throw rejection?.exception ?? error;
    }
  }

  addMembershipByEmail(actorId: string, companyId: string, email: string) {
    const normalizedEmail = email.trim();
    return this.mutate(actorId, companyId, '', 'company.membership_grant', 'customer', () => {
      const target = this.db.prepare("SELECT id FROM users WHERE lower(email)=? AND status='active'").get(normalizedEmail.toLowerCase()) as { id: string } | undefined;
      if (!target) this.reject('active_user_not_found', new NotFoundException('Active user not found'));
      return this.grantMembership(actorId, companyId, target.id);
    });
  }

  grantMembershipByUserId(actorId: string, companyId: string, targetUserId: string) {
    return this.mutate(actorId, companyId, targetUserId, 'company.membership_grant', 'customer', () => {
      const target = this.db.prepare("SELECT id FROM users WHERE id=? AND status='active'").get(targetUserId) as { id: string } | undefined;
      if (!target) this.reject('active_user_not_found', new NotFoundException('Active user not found'));
      return this.grantMembership(actorId, companyId, target.id);
    });
  }

  private grantMembership(actorId: string, companyId: string, targetUserId: string) {
    const existing = this.db.prepare('SELECT 1 FROM user_company_access WHERE user_id=? AND company_id=?').get(targetUserId, companyId);
    if (existing) {
      const metadata = { companyId, targetUserId, roleCode: 'customer', result: 'already_member' };
      this.accounting.audit(actorId, 'company.membership_granted', 'user', targetUserId, metadata);
      return { userId: targetUserId, companyId, status: 'already_member' };
    }
    const customerRole = this.db.prepare("SELECT id FROM roles WHERE code='customer'").get() as { id: string } | undefined;
    if (!customerRole) this.reject('role_not_found', new NotFoundException('Customer role not found'));
    this.db.prepare('INSERT INTO user_company_access(user_id,company_id,granted_by) VALUES(?,?,?)').run(targetUserId, companyId, actorId);
    this.db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
      .run(targetUserId, companyId, customerRole.id, actorId);
    const metadata = { companyId, targetUserId, roleCode: 'customer', result: 'granted' };
    this.accounting.audit(actorId, 'company.membership_granted', 'user', targetUserId, metadata);
    this.accounting.audit(actorId, 'identity.role_granted', 'user', targetUserId, metadata);
    return { userId: targetUserId, companyId, status: 'granted' };
  }

  revokeMembership(actorId: string, companyId: string, targetUserId: string) {
    return this.mutate(actorId, companyId, targetUserId, 'company.access_revoke', undefined, () => {
      const member = this.db.prepare('SELECT u.status FROM user_company_access a JOIN users u ON u.id=a.user_id WHERE a.user_id=? AND a.company_id=?')
        .get(targetUserId, companyId) as { status: string } | undefined;
      if (!member) this.reject('active_member_not_found', new NotFoundException('Company member not found'));
      const roles = this.db.prepare('SELECT r.code FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? AND ur.company_id=? ORDER BY r.code')
        .all(targetUserId, companyId) as Array<{ code: string }>;
      const managers = activeCompanyManagers(this.db, companyId);
      if (managers.includes(targetUserId) && managers.length <= 1) {
        this.reject('last_active_admin', new ConflictException('Cannot remove the last active company manager'));
      }
      const deleted = this.db.prepare('DELETE FROM user_company_access WHERE user_id=? AND company_id=?').run(targetUserId, companyId);
      if (!Number(deleted.changes)) this.reject('active_member_not_found', new NotFoundException('Company member not found'));
      const remainingRoles = this.db.prepare('SELECT COUNT(*) AS total FROM user_company_roles WHERE user_id=? AND company_id=?').get(targetUserId, companyId) as { total: number };
      if (remainingRoles.total !== 0) throw new ConflictException('Company role cascade did not remove memberships roles');
      const metadata = { companyId, targetUserId, result: 'revoked', roles: roles.map((role) => role.code) };
      this.accounting.audit(actorId, 'company.access_revoked', 'user', targetUserId, metadata);
      return { userId: targetUserId, companyId, status: 'revoked' };
    });
  }

  assignRole(actorId: string, companyId: string, targetUserId: string, roleCode: string) {
    return this.mutate(actorId, companyId, targetUserId, 'identity.role_grant', roleCode, () => {
      if (!(ASSIGNABLE_ROLE_CODES as readonly string[]).includes(roleCode)) {
        this.reject('role_not_assignable', new BadRequestException('Role is not assignable through this endpoint'));
      }
      const member = this.db.prepare(`SELECT 1 FROM users u JOIN user_company_access a ON a.user_id=u.id
        WHERE u.id=? AND u.status='active' AND a.company_id=?`).get(targetUserId, companyId);
      if (!member) this.reject('active_member_not_found', new NotFoundException('Active company member not found'));
      const role = this.db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode) as { id: string } | undefined;
      if (!role) this.reject('role_not_found', new NotFoundException('Role not found'));
      const result = this.db.prepare('INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
        .run(targetUserId, companyId, role.id, actorId);
      const status = Number(result.changes) ? 'granted' : 'already_granted';
      this.accounting.audit(actorId, 'identity.role_granted', 'user', targetUserId, { companyId, targetUserId, roleCode, result: status });
      return { companyId, userId: targetUserId, roleCode, status };
    });
  }

  removeRole(actorId: string, companyId: string, targetUserId: string, roleCode: string) {
    return this.mutate(actorId, companyId, targetUserId, 'identity.role_revoke', roleCode, () => {
      const imported = /^native:v[12]:[a-f0-9]{64}$/.test(roleCode)
        ? nativeCompanyRoles(this.db, companyId).get(roleCode) : undefined;
      if (!(ASSIGNABLE_ROLE_CODES as readonly string[]).includes(roleCode) &&
          (!imported || imported.userId !== targetUserId)) {
        this.reject('role_not_assignable', new BadRequestException('Role is not removable through this endpoint'));
      }
      const member = this.db.prepare(`SELECT u.status FROM users u JOIN user_company_access a ON a.user_id=u.id
        WHERE u.id=? AND a.company_id=?`).get(targetUserId, companyId) as {status: string}|undefined;
      if (!member || (!imported && member.status !== 'active')) this.reject('active_member_not_found', new NotFoundException('Company member not found'));
      const role = this.db.prepare('SELECT id FROM roles WHERE code=?').get(roleCode) as { id: string } | undefined;
      if (!role || (imported && role.id !== imported.id)) this.reject('role_not_found', new NotFoundException('Role not found'));
      const existing = this.db.prepare('SELECT 1 FROM user_company_roles WHERE user_id=? AND company_id=? AND role_id=?')
        .get(targetUserId, companyId, role.id);
      if (!existing) this.reject('role_not_assigned', new NotFoundException('Role assignment not found'));
      const wasManager = activeCompanyManagers(this.db, companyId).includes(targetUserId);
      this.db.prepare('DELETE FROM user_company_roles WHERE user_id=? AND company_id=? AND role_id=?').run(targetUserId, companyId, role.id);
      if (wasManager && activeCompanyManagers(this.db, companyId).length === 0) {
        this.reject('last_active_admin', new ConflictException('Cannot remove the last active company manager'));
      }
      this.accounting.audit(actorId, 'identity.role_revoked', 'user', targetUserId, { companyId, targetUserId, roleCode, result: 'revoked' });
      return { companyId, userId: targetUserId, roleCode, status: 'revoked' };
    });
  }
}
