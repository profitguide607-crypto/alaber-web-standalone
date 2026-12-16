import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { IsString, Matches, MaxLength } from 'class-validator';
import { createHash, createHmac } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export class WorkspaceScopeQuery {
  @IsString() @MaxLength(80) expectedOwnerUserId!: string;
  @IsString() @MaxLength(80) companyId!: string;
  @IsString() @MaxLength(80) warehouseId!: string;
  @IsString() @Matches(/^[a-f0-9]{64}$/) challenge!: string;
}

/** Read-only proof of the CURRENT server identity/scope. This neither imports
 * a workspace nor grants roles or releases embedded-host quarantine. The client
 * must separately verify the existing local owner; equal names/IDs are no proof.
 */
export function readWorkspaceScope(db: DatabaseSync, actor: string, input: WorkspaceScopeQuery) {
  const denied = () => new ForbiddenException('workspace_scope_ownership_required');
  if (!actor || input.expectedOwnerUserId !== actor) throw denied();
  if ([actor, input.companyId, input.warehouseId].some(v => typeof v !== 'string' ||
    !/^[A-Za-z0-9._:-]{1,80}$/.test(v)) || !/^[a-f0-9]{64}$/.test(input.challenge ?? '')) {
    throw new BadRequestException('workspace_scope_input_invalid');
  }
  const grants = db.prepare(`SELECT DISTINCT p.code,ur.role_id,ur.granted_at,a.granted_at AS access_granted_at
    FROM users u JOIN user_company_access a ON a.user_id=u.id
    JOIN companies c ON c.id=a.company_id AND c.is_active=1
    JOIN user_company_roles ur ON ur.user_id=u.id AND ur.company_id=c.id
    JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id
    WHERE u.id=? AND u.status='active' AND c.id=? ORDER BY p.code,ur.role_id`)
    .all(actor, input.companyId) as {code: string}[];
  if (!['companies:manage', 'users:manage'].every(p => grants.some(g => g.code === p))) throw denied();
  const company = db.prepare(`SELECT id,code,name_ar,name_en,functional_currency
    FROM companies WHERE id=? AND is_active=1`).get(input.companyId);
  const warehouse = db.prepare(`SELECT id,company_id,code,name_ar,name_en,storefront_enabled
    FROM warehouses WHERE id=? AND company_id=? AND is_active=1`).get(input.warehouseId, input.companyId);
  if (!company || !warehouse) throw denied();
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret || Buffer.byteLength(secret) < 32) throw new Error('Workspace scope signing configuration missing');
  // Domain separation; no secret, password verifier, access/refresh or guest token.
  // Rotation fails closed: prior reviews cannot silently switch server identity.
  const authorityId = createHmac('sha256', secret).update('alaber-workspace-scope-authority-v1').digest('hex');
  const revision = createHash('sha256').update(JSON.stringify([authorityId, actor, company, warehouse, grants])).digest('hex');
  const checkedAt = new Date();
  return {protocol: 'workspace-scope-review-v1', expected_owner_required: true,
    owner_user_id: actor, challenge: input.challenge, authority_id: authorityId,
    company, warehouse, revision, checked_at: checkedAt.toISOString(),
    expires_at: new Date(checkedAt.getTime() + 120000).toISOString(),
    grants_permissions: false, data_imported: false, authority_activated: false,
    phone_ownership_verified: false};
}
