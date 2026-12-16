export const marketplaceOfferEngineMigration = `
CREATE TABLE marketplace_offer_redemptions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  offer_id TEXT NOT NULL REFERENCES marketplace_offers(id) ON DELETE RESTRICT,
  order_id TEXT REFERENCES orders(id) ON DELETE RESTRICT,
  customer_id TEXT REFERENCES customers(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  discount_minor INTEGER NOT NULL CHECK(discount_minor >= 0),
  currency TEXT NOT NULL CHECK(length(currency)=3),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK(status IN ('reserved','committed','released','reversed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  committed_at TEXT,
  UNIQUE(company_id,offer_id,idempotency_key)
);
CREATE INDEX idx_marketplace_offer_redemptions_order ON marketplace_offer_redemptions(order_id,status);
CREATE INDEX idx_marketplace_offer_redemptions_usage ON marketplace_offer_redemptions(company_id,offer_id,status,created_at);
`;
