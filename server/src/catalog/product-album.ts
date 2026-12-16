/**
 * Product image album rules.
 *
 * Kept free of Nest DI so the rules can be proven against a real SQLite engine
 * in tests without booting the application. The storage constraints (one cover
 * per product, unique position) live in the schema; this module supplies the
 * ordering and validation that a constraint cannot express.
 */

export interface AlbumStatement {
  run(...params: unknown[]): { changes: number | bigint };
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

export interface AlbumDatabase {
  prepare(sql: string): AlbumStatement;
}

export const MAX_IMAGES_PER_PRODUCT = 10;

export const ALLOWED_IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;

export class AlbumError extends Error {
  constructor(
    readonly code:
      | 'empty_product'
      | 'invalid_key'
      | 'invalid_type'
      | 'too_many'
      | 'not_found'
      | 'not_owner'
      | 'bad_order'
      | 'unsupported_mime',
    message: string,
  ) {
    super(message);
    this.name = 'AlbumError';
  }
}

export interface ProductImage {
  id: string;
  productId: string;
  variantId: string | null;
  storageKey: string;
  altText: string;
  position: number;
  isPrimary: boolean;
  contentType: string;
  byteSize: number;
}

function assertKey(value: string, name: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new AlbumError('invalid_key', `${name} is required`);
  if (trimmed.length > 512) throw new AlbumError('invalid_key', `${name} is too long`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(trimmed)) {
    throw new AlbumError('invalid_key', `${name} contains control characters`);
  }
  return trimmed;
}

export function newImageId(random: () => number = Math.random): string {
  let out = 'img_';
  for (let i = 0; i < 16; i++) out += Math.floor(random() * 16).toString(16);
  return out;
}

export function addImage(
  db: AlbumDatabase,
  input: {
    productId: string;
    storageKey: string;
    altText?: string;
    variantId?: string | null;
    contentType?: string;
    byteSize?: number;
    width?: number | null;
    height?: number | null;
    makePrimary?: boolean;
    now?: number;
    id?: string;
  },
): ProductImage {
  const productId = assertKey(input.productId, 'productId');
  const storageKey = assertKey(input.storageKey, 'storageKey');
  const contentType = input.contentType ?? 'image/jpeg';
  if (!(ALLOWED_IMAGE_TYPES as readonly string[]).includes(contentType)) {
    throw new AlbumError('unsupported_mime', `unsupported content type ${contentType}`);
  }

  const existing = db
    .prepare('SELECT COUNT(*) AS n, COALESCE(MAX(position), -1) AS top FROM x7_album_images WHERE product_id = ?')
    .get(productId) as { n: number; top: number };
  if (Number(existing.n) >= MAX_IMAGES_PER_PRODUCT) {
    throw new AlbumError(
      'too_many',
      `a product may hold at most ${MAX_IMAGES_PER_PRODUCT} images`,
    );
  }

  const id = input.id ?? newImageId();
  const position = Number(existing.top) + 1;
  const hasPrimary = db
    .prepare('SELECT 1 AS one FROM x7_album_images WHERE product_id = ? AND is_primary = 1')
    .get(productId);
  const isPrimary = input.makePrimary === true || !hasPrimary;

  if (isPrimary) clearPrimary(db, productId);

  db.prepare(
    `INSERT INTO x7_album_images(id, product_id, variant_id, storage_key, alt_text, position,
       is_primary, width, height, content_type, byte_size, created_at_ms)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    productId,
    input.variantId ?? null,
    storageKey,
    (input.altText ?? '').slice(0, 300),
    position,
    isPrimary ? 1 : 0,
    input.width ?? null,
    input.height ?? null,
    contentType,
    input.byteSize ?? 0,
    input.now ?? Date.now(),
  );

  return {
    id,
    productId,
    variantId: input.variantId ?? null,
    storageKey,
    altText: input.altText ?? '',
    position,
    isPrimary,
    contentType,
    byteSize: input.byteSize ?? 0,
  };
}

export function clearPrimary(db: AlbumDatabase, productId: string): void {
  db.prepare('UPDATE x7_album_images SET is_primary = 0 WHERE product_id = ? AND is_primary = 1').run(
    productId,
  );
}

export function setPrimary(db: AlbumDatabase, productId: string, imageId: string): void {
  const row = db
    .prepare('SELECT product_id FROM x7_album_images WHERE id = ?')
    .get(imageId) as { product_id: string } | undefined;
  if (!row) throw new AlbumError('not_found', `image ${imageId} does not exist`);
  if (row.product_id !== productId) {
    throw new AlbumError('not_owner', `image ${imageId} belongs to another product`);
  }
  clearPrimary(db, productId);
  db.prepare('UPDATE x7_album_images SET is_primary = 1 WHERE id = ?').run(imageId);
}

/**
 * Rewrites positions to the given order.
 *
 * Two-phase on purpose: `UNIQUE(product_id, position)` makes a straight swap
 * collide with itself halfway through, so positions are first parked in a
 * negative range that no real row can occupy.
 */
export function reorder(db: AlbumDatabase, productId: string, orderedIds: string[]): void {
  const current = db
    .prepare('SELECT id FROM x7_album_images WHERE product_id = ?')
    .all(productId)
    .map((r) => r.id as string);
  if (current.length !== orderedIds.length) {
    throw new AlbumError('bad_order', 'the new order must list every image exactly once');
  }
  const known = new Set(current);
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (!known.has(id)) throw new AlbumError('not_owner', `image ${id} is not on this product`);
    if (seen.has(id)) throw new AlbumError('bad_order', `image ${id} is listed twice`);
    seen.add(id);
  }

  const park = db.prepare('UPDATE x7_album_images SET position = ? WHERE id = ?');
  orderedIds.forEach((id, index) => park.run(-(index + 1), id));
  const place = db.prepare('UPDATE x7_album_images SET position = ? WHERE id = ?');
  orderedIds.forEach((id, index) => place.run(index, id));
}

export function removeImage(db: AlbumDatabase, productId: string, imageId: string): boolean {
  const row = db
    .prepare('SELECT is_primary FROM x7_album_images WHERE id = ? AND product_id = ?')
    .get(imageId, productId) as { is_primary: number } | undefined;
  if (!row) return false;
  db.prepare('DELETE FROM x7_album_images WHERE id = ? AND product_id = ?').run(imageId, productId);
  const remaining = db
    .prepare('SELECT id FROM x7_album_images WHERE product_id = ? ORDER BY position ASC')
    .all(productId)
    .map((r) => r.id as string);
  reorder(db, productId, remaining);
  if (row.is_primary === 1 && remaining.length > 0) {
    db.prepare('UPDATE x7_album_images SET is_primary = 1 WHERE id = ?').run(remaining[0]);
  }
  return true;
}

export function listImages(db: AlbumDatabase, productId: string): ProductImage[] {
  return db
    .prepare('SELECT * FROM x7_album_images WHERE product_id = ? ORDER BY position ASC')
    .all(productId)
    .map((row) => ({
      id: row.id as string,
      productId: row.product_id as string,
      variantId: (row.variant_id as string | null) ?? null,
      storageKey: row.storage_key as string,
      altText: row.alt_text as string,
      position: Number(row.position),
      isPrimary: Number(row.is_primary) === 1,
      contentType: row.content_type as string,
      byteSize: Number(row.byte_size),
    }));
}

/** Cover for a grid card: the primary image, else the first by position. */
export function coverImage(db: AlbumDatabase, productId: string): ProductImage | null {
  const images = listImages(db, productId);
  if (images.length === 0) return null;
  return images.find((image) => image.isPrimary) ?? images[0];
}
