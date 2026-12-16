export const catalogIdentifiersMigration = `
ALTER TABLE product_variants ADD COLUMN barcode TEXT;
ALTER TABLE product_variants ADD COLUMN qr_code TEXT;
ALTER TABLE product_variants ADD COLUMN manufacture_date TEXT;
ALTER TABLE product_variants ADD COLUMN expiry_date TEXT;
CREATE UNIQUE INDEX idx_product_variants_barcode ON product_variants(barcode) WHERE barcode IS NOT NULL AND barcode<>'';
CREATE UNIQUE INDEX idx_product_variants_qr_code ON product_variants(qr_code) WHERE qr_code IS NOT NULL AND qr_code<>'';
CREATE INDEX idx_product_variants_dates ON product_variants(expiry_date,manufacture_date);
`;
