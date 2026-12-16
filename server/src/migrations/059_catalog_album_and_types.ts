export const catalogAlbumAndTypesMigration = `
CREATE TABLE IF NOT EXISTS x7_product_types (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
  parent_id TEXT, icon TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL, updated_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_types_parent ON x7_product_types(parent_id, sort_order);

CREATE TABLE IF NOT EXISTS x7_type_attributes (
  id TEXT PRIMARY KEY, product_type_id TEXT NOT NULL, code TEXT NOT NULL, label TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('text','number','select','multiselect','boolean','date')),
  options_json TEXT NOT NULL DEFAULT '[]', required INTEGER NOT NULL DEFAULT 0,
  filterable INTEGER NOT NULL DEFAULT 1, group_label TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0, UNIQUE (product_type_id, code)
);
CREATE INDEX IF NOT EXISTS idx_x7_attrs_type ON x7_type_attributes(product_type_id, sort_order);

CREATE TABLE IF NOT EXISTS x7_album_images (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL, variant_id TEXT,
  storage_key TEXT NOT NULL, alt_text TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  width INTEGER, height INTEGER, content_type TEXT NOT NULL DEFAULT 'image/jpeg',
  byte_size INTEGER NOT NULL DEFAULT 0, created_at_ms INTEGER NOT NULL,
  UNIQUE (product_id, position)
);
CREATE INDEX IF NOT EXISTS idx_x7_album_product ON x7_album_images(product_id, position);
CREATE UNIQUE INDEX IF NOT EXISTS idx_x7_album_primary
  ON x7_album_images(product_id) WHERE is_primary = 1;

CREATE TABLE IF NOT EXISTS x7_attr_values (
  product_id TEXT NOT NULL, attribute_id TEXT NOT NULL, value TEXT NOT NULL,
  PRIMARY KEY (product_id, attribute_id, value)
);
CREATE INDEX IF NOT EXISTS idx_x7_attr_values ON x7_attr_values(attribute_id, value);

CREATE TABLE IF NOT EXISTS x7_offers (
  id TEXT PRIMARY KEY, product_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('percentage','fixed','bundle','free_shipping')),
  value_bp INTEGER NOT NULL DEFAULT 0 CHECK (value_bp >= 0),
  amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT '', starts_at_ms INTEGER, ends_at_ms INTEGER,
  min_quantity INTEGER NOT NULL DEFAULT 1 CHECK (min_quantity > 0),
  active INTEGER NOT NULL DEFAULT 1, created_at_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_x7_offers_product ON x7_offers(product_id, active);
`;
