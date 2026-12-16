export const multiCurrencyMigration = `
CREATE TABLE currencies (
  code TEXT PRIMARY KEY CHECK(code GLOB '[A-Z][A-Z][A-Z]'),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  minor_unit INTEGER NOT NULL CHECK(minor_unit BETWEEN 0 AND 4),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1))
);
INSERT INTO currencies(code,name_ar,name_en,minor_unit) VALUES
 ('JOD','دينار أردني','Jordanian Dinar',3),
 ('USD','دولار أمريكي','US Dollar',2),
 ('EUR','يورو','Euro',2),
 ('GBP','جنيه إسترليني','Pound Sterling',2),
 ('SAR','ريال سعودي','Saudi Riyal',2),
 ('AED','درهم إماراتي','UAE Dirham',2),
 ('KWD','دينار كويتي','Kuwaiti Dinar',3),
 ('BHD','دينار بحريني','Bahraini Dinar',3);
CREATE TABLE company_exchange_rates (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  currency_code TEXT NOT NULL REFERENCES currencies(code) ON DELETE RESTRICT,
  base_currency TEXT NOT NULL REFERENCES currencies(code) ON DELETE RESTRICT,
  rate_numerator INTEGER NOT NULL CHECK(rate_numerator>0),
  rate_denominator INTEGER NOT NULL CHECK(rate_denominator>0),
  valid_from TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY(company_id,currency_code,valid_from),
  CHECK(currency_code<>base_currency)
);
CREATE INDEX idx_exchange_rate_at ON company_exchange_rates(company_id,currency_code,valid_from DESC);
CREATE TRIGGER exchange_rate_validate BEFORE INSERT ON company_exchange_rates
WHEN (SELECT functional_currency FROM companies WHERE id=NEW.company_id) IS NULL
  OR NEW.base_currency<>(SELECT functional_currency FROM companies WHERE id=NEW.company_id)
  OR (SELECT is_active FROM currencies WHERE code=NEW.currency_code)<>1
BEGIN SELECT RAISE(ABORT,'exchange rate must use the company functional currency and an active currency'); END;
CREATE TRIGGER exchange_rate_immutable_update BEFORE UPDATE ON company_exchange_rates
BEGIN SELECT RAISE(ABORT,'exchange rate history is immutable'); END;
CREATE TRIGGER exchange_rate_immutable_delete BEFORE DELETE ON company_exchange_rates
BEGIN SELECT RAISE(ABORT,'exchange rate history cannot be deleted'); END;
CREATE TABLE order_currency_quotes (
  order_id TEXT PRIMARY KEY REFERENCES orders(id) ON DELETE RESTRICT,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  from_currency TEXT NOT NULL REFERENCES currencies(code) ON DELETE RESTRICT,
  to_currency TEXT NOT NULL REFERENCES currencies(code) ON DELETE RESTRICT,
  from_amount_minor INTEGER NOT NULL CHECK(from_amount_minor>=0),
  to_amount_minor INTEGER NOT NULL CHECK(to_amount_minor>=0),
  rate_numerator INTEGER NOT NULL CHECK(rate_numerator>0),
  rate_denominator INTEGER NOT NULL CHECK(rate_denominator>0),
  source_rate_numerator INTEGER NOT NULL CHECK(source_rate_numerator>0),
  source_rate_denominator INTEGER NOT NULL CHECK(source_rate_denominator>0),
  target_rate_numerator INTEGER NOT NULL CHECK(target_rate_numerator>0),
  target_rate_denominator INTEGER NOT NULL CHECK(target_rate_denominator>0),
  effective_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER order_currency_quote_validate BEFORE INSERT ON order_currency_quotes
WHEN NEW.company_id<>(SELECT company_id FROM orders WHERE id=NEW.order_id)
  OR NEW.from_currency<>(SELECT currency FROM orders WHERE id=NEW.order_id)
  OR NEW.from_amount_minor<>(SELECT total_minor FROM orders WHERE id=NEW.order_id)
BEGIN SELECT RAISE(ABORT,'currency quote must match the order total and source currency'); END;
CREATE TRIGGER order_currency_quote_immutable_update BEFORE UPDATE ON order_currency_quotes
BEGIN SELECT RAISE(ABORT,'order currency quote is immutable'); END;
CREATE TRIGGER order_currency_quote_immutable_delete BEFORE DELETE ON order_currency_quotes
BEGIN SELECT RAISE(ABORT,'order currency quote cannot be deleted'); END;
ALTER TABLE payment_receipts ADD COLUMN tender_currency TEXT REFERENCES currencies(code) ON DELETE RESTRICT;
ALTER TABLE payment_receipts ADD COLUMN tender_amount_minor INTEGER CHECK(tender_amount_minor IS NULL OR tender_amount_minor>0);
ALTER TABLE payment_receipts ADD COLUMN conversion_rate_numerator INTEGER CHECK(conversion_rate_numerator IS NULL OR conversion_rate_numerator>0);
ALTER TABLE payment_receipts ADD COLUMN conversion_rate_denominator INTEGER CHECK(conversion_rate_denominator IS NULL OR conversion_rate_denominator>0);
ALTER TABLE payment_receipts ADD COLUMN fx_effective_at TEXT;
`;
