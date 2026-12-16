export const catalogImagesMigration = `
ALTER TABLE product_images ADD COLUMN storage_key TEXT;
ALTER TABLE product_images ADD COLUMN mime_type TEXT NOT NULL DEFAULT 'image/jpeg';
ALTER TABLE product_images ADD COLUMN byte_size INTEGER;
ALTER TABLE product_images ADD COLUMN width INTEGER;
ALTER TABLE product_images ADD COLUMN height INTEGER;
ALTER TABLE product_images ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1));
CREATE UNIQUE INDEX idx_product_images_storage_key ON product_images(storage_key) WHERE storage_key IS NOT NULL;
CREATE INDEX idx_product_images_primary ON product_images(product_id,is_primary,sort_order);
`;
