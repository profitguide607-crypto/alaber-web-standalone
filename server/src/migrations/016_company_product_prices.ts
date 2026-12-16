export const companyProductPricesMigration = `
CREATE TABLE company_product_prices (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  variant_id TEXT NOT NULL REFERENCES product_variants(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>=0),
  valid_from TEXT NOT NULL,
  valid_until TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(company_id,variant_id,valid_from),
  CHECK(valid_until IS NULL OR valid_until>valid_from)
);
CREATE INDEX idx_company_price_current ON company_product_prices(company_id,variant_id,valid_from DESC);
CREATE TRIGGER company_price_no_overlap BEFORE INSERT ON company_product_prices
WHEN EXISTS(SELECT 1 FROM company_product_prices p WHERE p.company_id=NEW.company_id AND p.variant_id=NEW.variant_id
  AND NEW.valid_from<COALESCE(p.valid_until,'9999-12-31T23:59:59.999Z')
  AND p.valid_from<COALESCE(NEW.valid_until,'9999-12-31T23:59:59.999Z'))
BEGIN SELECT RAISE(ABORT,'company price validity intervals cannot overlap'); END;
CREATE TRIGGER company_price_currency_validate BEFORE INSERT ON company_product_prices
WHEN (SELECT functional_currency FROM companies WHERE id=NEW.company_id) IS NULL
  OR NEW.currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
BEGIN SELECT RAISE(ABORT,'company price currency must match the functional currency'); END;
CREATE TRIGGER company_price_history_update BEFORE UPDATE ON company_product_prices
WHEN NEW.company_id<>OLD.company_id OR NEW.variant_id<>OLD.variant_id OR NEW.currency<>OLD.currency
  OR NEW.amount_minor<>OLD.amount_minor OR NEW.valid_from<>OLD.valid_from OR NEW.created_by IS NOT OLD.created_by
  OR OLD.valid_until IS NOT NULL OR NEW.valid_until IS NULL
BEGIN SELECT RAISE(ABORT,'company price history is immutable except closing its validity interval'); END;
CREATE TRIGGER company_price_no_delete BEFORE DELETE ON company_product_prices
BEGIN SELECT RAISE(ABORT,'company price history cannot be deleted'); END;
`;
