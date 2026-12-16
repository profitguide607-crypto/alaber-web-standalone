import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';
import { cartRevision } from './cart-mutation';

/** Start from per-owner indexes, never scan every other account's history. */
export const LINKED_ACCOUNT_ORDERS_SQL = `WITH visible_order_ids AS (
  SELECT id FROM orders WHERE user_id=?
  UNION SELECT linked.id FROM guest_account_links l JOIN orders linked INDEXED BY idx_guest_orders
    ON linked.guest_session_id=l.guest_session_id AND linked.company_id=l.company_id WHERE l.user_id=?
  ) SELECT o.id,o.company_id,o.order_number,o.status,o.currency,o.total_minor,o.created_at,o.sales_invoice_id,
  q.to_currency AS quoted_currency,q.to_amount_minor AS quoted_total_minor
  FROM visible_order_ids visible JOIN orders o ON o.id=visible.id
  LEFT JOIN order_currency_quotes q ON q.order_id=o.id ORDER BY o.created_at DESC`;

type Scope = { companyId: string; warehouseId: string };
type Guest = { id: string; company_id: string; warehouse_id: string; expires_at: string };
type Line = { variant_id: string; quantity: number };
type LinkCommand = Scope & { confirmed: boolean; expectedOwnerUserId: string; expectedCartRevision: string; expectedGuestRevision: string };
const digest = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
const blocked = () => new ForbiddenException('guest_account_ownership_required');
function requireEnabled() {
  if (process.env.ALABER_GUEST_ACCOUNT_LINKS_ENABLED !== 'true') {
    throw new ServiceUnavailableException('guest_account_link_disabled');
  }
}

/** The client verifies this authenticated contract before sending an irreversible
 * link, so an older backend cannot silently strip the expected owner field. */
export function guestLinkOwnerCapabilities(actor: string) {
  requireEnabled();
  if (!/^[A-Za-z0-9._:-]{1,80}$/.test(actor ?? '')) throw blocked();
  return { protocol: 'guest-account-link-v1', owner_contract: 'guest-link-owner-v1',
    owner_user_id: actor, expectedOwnerUserIdRequired: true, durable_receipt_replay: true,
    grants_permissions: false, phone_ownership_verified: false };
}

export type OwnedOrderScope = { user_id: string | null; company_id: string;
  warehouse_id: string | null; guest_session_id: string | null };
export type OrderPrincipal = { user: string | null; guest: string | null; key: string; actor: string | null };

/** One revocation rule for ALL guest-token consumers, including receipts and
 * returns. Returning null exposes no token, phone or other account details. */
export function activeUnlinkedGuest(db: DatabaseSync, token: string): Guest | null {
  if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
  const guest = db.prepare(`SELECT g.id,g.company_id,g.warehouse_id,g.expires_at FROM guest_sessions g
    WHERE g.token_hash=? AND g.expires_at>? AND NOT EXISTS(
      SELECT 1 FROM guest_account_links l WHERE l.guest_session_id=g.id)`)
    .get(tokenHash(token), new Date().toISOString()) as Guest | undefined;
  return guest ?? null;
}

/** Preserve the historical request principal after a link. This lets the
 * authenticated account continue the SAME return request and idempotency key,
 * while audit records the actual account. No ownership or order row is edited.
 * Deliberately independent of the write-enable flag: disabling new links must
 * not orphan already-linked history or restore a consumed guest bearer. */
export function orderOwnershipPrincipal(db: DatabaseSync, actor: string, order: OwnedOrderScope): OrderPrincipal | null {
  if (!actor || !db.prepare("SELECT 1 FROM users WHERE id=? AND status='active'").get(actor)) return null;
  if (order.user_id === actor) return { user: actor, guest: null, key: 'user:' + actor, actor };
  if (!order.guest_session_id || !order.warehouse_id) return null;
  const link = db.prepare(`SELECT 1 FROM guest_account_links WHERE user_id=? AND guest_session_id=?
    AND company_id=? AND warehouse_id=?`).get(actor, order.guest_session_id, order.company_id, order.warehouse_id);
  return link ? { user: null, guest: order.guest_session_id, key: 'guest:' + order.guest_session_id, actor } : null;
}

/** Pure review plan. No prices, balances, role grants or new product IDs. */
export function planGuestCartMerge(account: readonly Line[], guest: readonly Line[]): Line[] {
  const result = new Map<string, number>();
  for (const rows of [account, guest]) {
    const seen = new Set<string>();
    for (const row of rows) {
      if (typeof row.variant_id !== 'string' || !row.variant_id || row.variant_id.length > 80 ||
          seen.has(row.variant_id) || !Number.isSafeInteger(row.quantity) || row.quantity < 1 || row.quantity > 100) {
        throw new ConflictException('guest_cart_review_required');
      }
      seen.add(row.variant_id);
      const quantity = (result.get(row.variant_id) ?? 0) + row.quantity;
      if (quantity > 100) throw new ConflictException('guest_cart_quantity_conflict');
      result.set(row.variant_id, quantity);
    }
  }
  return [...result].sort(([a], [b]) => a.localeCompare(b)).map(([variant_id, quantity]) => ({ variant_id, quantity }));
}

function scopedGuest(db: DatabaseSync, actor: string, token: string, scope: Scope): Guest {
  if (!actor || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) ||
      [scope.companyId, scope.warehouseId].some(v => typeof v !== 'string' || !v || v.trim() !== v || v.length > 80)) {
    throw blocked();
  }
  if (!db.prepare(`SELECT 1 FROM users u JOIN companies c ON c.id=? AND c.is_active=1
    JOIN warehouses w ON w.id=? AND w.company_id=c.id AND w.is_active=1 AND w.storefront_enabled=1
    WHERE u.id=? AND u.status='active'`).get(scope.companyId, scope.warehouseId, actor)) throw blocked();
  const guest = db.prepare('SELECT id,company_id,warehouse_id,expires_at FROM guest_sessions WHERE token_hash=?')
    .get(tokenHash(token)) as Guest | undefined;
  if (!guest || guest.company_id !== scope.companyId || guest.warehouse_id !== scope.warehouseId) throw blocked();
  return guest;
}

function activeGuest(db: DatabaseSync, guest: Guest) {
  if (guest.expires_at <= new Date().toISOString() ||
      db.prepare('SELECT 1 FROM guest_account_links WHERE guest_session_id=?').get(guest.id)) throw blocked();
}

function review(db: DatabaseSync, actor: string, guest: Guest) {
  const cart = db.prepare('SELECT id,company_id,warehouse_id FROM carts WHERE user_id=?').get(actor) as
    { id: string; company_id: string | null; warehouse_id: string | null } | undefined;
  const account = cart ? db.prepare('SELECT variant_id,quantity FROM cart_items WHERE cart_id=? ORDER BY variant_id').all(cart.id) as Line[] : [];
  if (account.length && (cart!.company_id !== guest.company_id || cart!.warehouse_id !== guest.warehouse_id)) {
    throw new ConflictException('guest_cart_account_scope_conflict');
  }
  const lines = db.prepare('SELECT variant_id,quantity FROM guest_cart_items WHERE guest_session_id=? ORDER BY variant_id').all(guest.id) as Line[];
  const orders = db.prepare('SELECT id FROM orders WHERE guest_session_id=? AND company_id=? ORDER BY id').all(guest.id, guest.company_id);
  return { lines, orders, plan: planGuestCartMerge(account, lines), cartRevision: cartRevision(db, actor),
    guestRevision: digest([guest.id, guest.company_id, guest.warehouse_id, lines, orders]) };
}

/** Both proof sources are required. Nothing is linked merely by contact phone. */
export function previewGuestAccountLink(db: DatabaseSync, actor: string, token: string, scope: Scope) {
  requireEnabled();
  db.exec('BEGIN');
  try {
    const guest = scopedGuest(db, actor, token, scope); activeGuest(db, guest);
    const r = review(db, actor, guest);
    const response = { protocol: 'guest-account-link-v1', guest_session_id: guest.id, owner_user_id: actor,
      company_id: guest.company_id, warehouse_id: guest.warehouse_id, cartRevision: r.cartRevision,
      guestRevision: r.guestRevision, guest_item_count: r.lines.length, guest_order_count: r.orders.length,
      merged_quantities: r.plan, phone_ownership_verified: false, grants_permissions: false };
    db.exec('COMMIT'); return response;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}

/** Atomic edge + canonical cart adoption + audit. Original historical orders,
 * guest/customer IDs, financial documents and chat authors are NEVER rewritten.
 * setCart is the existing CommerceService path, including stock/scope guards.
 */
export function linkGuestAccount(db: DatabaseSync, actor: string, token: string, key: string, command: LinkCommand,
  setCart: (variantId: string, quantity: number, companyId: string, warehouseId: string) => unknown) {
  requireEnabled();
  // Bind consent to the account BEFORE starting a transaction or adopting any
  // cart/history. Checking an acknowledgement after commit is too late.
  if (typeof command.expectedOwnerUserId !== 'string' ||
      command.expectedOwnerUserId.trim() !== command.expectedOwnerUserId ||
      !/^[A-Za-z0-9._:-]{1,80}$/.test(command.expectedOwnerUserId)) {
    throw new BadRequestException('guest_account_expected_owner_required');
  }
  if (command.expectedOwnerUserId !== actor) throw blocked();
  if (command.confirmed !== true || !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key) ||
      !/^[a-f0-9]{64}$/.test(command.expectedCartRevision) || !/^[a-f0-9]{64}$/.test(command.expectedGuestRevision)) {
    throw new BadRequestException('guest_account_review_and_operation_required');
  }
  const hash = digest(['guest-account-link-v1', actor, tokenHash(token ?? ''), command.companyId,
    command.warehouseId, command.expectedCartRevision, command.expectedGuestRevision]);
  db.exec('BEGIN IMMEDIATE');
  try {
    const guest = scopedGuest(db, actor, token, command);
    const prior = db.prepare('SELECT user_id,operation_id,request_hash,response_json FROM guest_account_links WHERE guest_session_id=?')
      .get(guest.id) as { user_id: string; operation_id: string; request_hash: string; response_json: string } | undefined;
    if (prior) {
      if (prior.user_id !== actor) throw blocked();
      if (prior.operation_id !== key || prior.request_hash !== hash) throw new ConflictException('guest_account_operation_conflict');
      const result = JSON.parse(prior.response_json); db.exec('COMMIT'); return result;
    }
    activeGuest(db, guest);
    if (db.prepare('SELECT 1 FROM guest_account_links WHERE user_id=? AND operation_id=?').get(actor, key)) {
      throw new ConflictException('guest_account_operation_conflict');
    }
    const r = review(db, actor, guest);
    if (r.cartRevision !== command.expectedCartRevision || r.guestRevision !== command.expectedGuestRevision) {
      throw new ConflictException('guest_account_review_stale');
    }
    const guestVariants = new Set(r.lines.map(row => row.variant_id));
    for (const row of r.plan) {
      if (guestVariants.has(row.variant_id)) setCart(row.variant_id, row.quantity, guest.company_id, guest.warehouse_id);
    }
    const response = { linked: true, protocol: 'guest-account-link-v1', owner_user_id: actor,
      guest_session_id: guest.id, company_id: guest.company_id, warehouse_id: guest.warehouse_id,
      adopted_cart_lines: r.lines.length, linked_order_count: r.orders.length, operation_id: key,
      cartRevision: cartRevision(db, actor), phone_ownership_verified: false, grants_permissions: false };
    db.prepare(`INSERT INTO guest_account_links(guest_session_id,user_id,company_id,warehouse_id,operation_id,request_hash,response_json)
      VALUES(?,?,?,?,?,?,?)`).run(guest.id, actor, guest.company_id, guest.warehouse_id, key, hash, JSON.stringify(response));
    db.prepare('DELETE FROM guest_cart_items WHERE guest_session_id=?').run(guest.id);
    db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,'identity.guest_link','guest_session',?,?)`).run(randomUUID(), actor, guest.id,
      JSON.stringify({ company_id: guest.company_id, warehouse_id: guest.warehouse_id, operation_id: key,
        cart_lines: r.lines.length, orders: r.orders.length, proof: 'account_session_and_guest_bearer', phone_verified: false }));
    db.exec('COMMIT'); return response;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
