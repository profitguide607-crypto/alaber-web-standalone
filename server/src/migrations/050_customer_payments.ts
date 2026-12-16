export const customerPaymentsMigration = `
CREATE TABLE company_payment_settings (
  company_id TEXT PRIMARY KEY REFERENCES companies(id) ON DELETE RESTRICT,
  retention_days INTEGER CHECK(retention_days IS NULL OR retention_days>0),
  updated_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE customer_payment_methods (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  transfer_type TEXT NOT NULL CHECK(transfer_type IN ('bank_transfer','wallet_transfer')),
  public_label TEXT NOT NULL CHECK(length(trim(public_label)) BETWEEN 2 AND 120),
  public_instructions TEXT NOT NULL CHECK(length(trim(public_instructions)) BETWEEN 2 AND 1000),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  bank_account_id TEXT REFERENCES bank_accounts(id) ON DELETE RESTRICT,
  is_active INTEGER NOT NULL DEFAULT 0 CHECK(is_active IN (0,1)),
  created_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,bank_account_id) REFERENCES bank_accounts(company_id,id) ON DELETE RESTRICT
);
CREATE INDEX idx_customer_payment_methods_active ON customer_payment_methods(company_id,is_active,currency);
CREATE TRIGGER customer_payment_method_enable_validate BEFORE UPDATE OF is_active ON customer_payment_methods
WHEN NEW.is_active=1 AND (NOT EXISTS(SELECT 1 FROM company_payment_settings s WHERE s.company_id=NEW.company_id AND s.retention_days>0)
  OR NEW.bank_account_id IS NULL OR NOT EXISTS(SELECT 1 FROM bank_accounts b JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id
    WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id AND b.is_active=1 AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1))
BEGIN SELECT RAISE(ABORT,'payment method requires positive retention and active company bank account'); END;
CREATE TRIGGER customer_payment_method_insert_validate BEFORE INSERT ON customer_payment_methods
WHEN NEW.is_active=1 OR (NEW.bank_account_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM bank_accounts b WHERE b.id=NEW.bank_account_id AND b.company_id=NEW.company_id))
BEGIN SELECT RAISE(ABORT,'payment methods start inactive and bank accounts must belong to company'); END;
CREATE TABLE customer_payment_proofs (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  invoice_id TEXT NOT NULL REFERENCES sales_invoices(id) ON DELETE RESTRICT,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  method_id TEXT NOT NULL,
  submitted_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  reference TEXT NOT NULL CHECK(length(trim(reference)) BETWEEN 2 AND 160),
  amount_minor INTEGER NOT NULL CHECK(amount_minor>0),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','rejected')),
  receipt_id TEXT UNIQUE REFERENCES payment_receipts(id) ON DELETE RESTRICT,
  reviewed_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  review_reason TEXT,
  submitted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT NOT NULL,
  reviewed_at TEXT,
  UNIQUE(company_id,id),
  FOREIGN KEY(company_id,invoice_id) REFERENCES sales_invoices(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,customer_id) REFERENCES customers(company_id,id) ON DELETE RESTRICT,
  FOREIGN KEY(company_id,method_id) REFERENCES customer_payment_methods(company_id,id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX idx_customer_payment_proofs_pending_invoice ON customer_payment_proofs(company_id,invoice_id) WHERE status='pending';
CREATE UNIQUE INDEX idx_customer_payment_proofs_reference ON customer_payment_proofs(company_id,method_id,reference);
CREATE INDEX idx_customer_payment_proofs_review ON customer_payment_proofs(company_id,status,submitted_at);
CREATE INDEX idx_customer_payment_proofs_expiry ON customer_payment_proofs(expires_at);
CREATE TRIGGER customer_payment_proof_validate BEFORE INSERT ON customer_payment_proofs
WHEN NOT EXISTS(SELECT 1 FROM sales_invoices i JOIN customer_payment_methods m ON m.id=NEW.method_id
  JOIN bank_accounts b ON b.id=m.bank_account_id AND b.company_id=m.company_id AND b.is_active=1
  JOIN accounts a ON a.id=b.ledger_account_id AND a.company_id=b.company_id AND a.account_type='asset' AND a.is_posting=1 AND a.is_active=1
  JOIN company_payment_settings s ON s.company_id=NEW.company_id AND s.retention_days>0
  WHERE i.id=NEW.invoice_id AND i.company_id=NEW.company_id AND i.customer_id=NEW.customer_id
    AND i.currency=NEW.currency AND m.company_id=NEW.company_id AND m.is_active=1 AND m.currency=NEW.currency
    AND i.status IN ('issued','partially_paid') AND NEW.amount_minor=i.total_minor-i.paid_minor
    AND NEW.expires_at=strftime('%Y-%m-%dT%H:%M:%fZ','now','+'||s.retention_days||' days'))
BEGIN SELECT RAISE(ABORT,'payment proof must match an active method, retention policy and full invoice balance'); END;
CREATE TRIGGER customer_payment_proof_immutable_financial BEFORE UPDATE ON customer_payment_proofs
WHEN NEW.company_id<>OLD.company_id OR NEW.invoice_id<>OLD.invoice_id OR NEW.customer_id<>OLD.customer_id
  OR NEW.method_id<>OLD.method_id OR NEW.submitted_by<>OLD.submitted_by OR NEW.reference<>OLD.reference
  OR NEW.amount_minor<>OLD.amount_minor OR NEW.currency<>OLD.currency OR NEW.submitted_at<>OLD.submitted_at
  OR NEW.expires_at<>OLD.expires_at
BEGIN SELECT RAISE(ABORT,'payment proof submission is immutable'); END;
CREATE TRIGGER customer_payment_proof_review_validate BEFORE UPDATE OF status ON customer_payment_proofs
WHEN OLD.status<>'pending' OR NEW.status NOT IN ('accepted','rejected') OR NEW.reviewed_by IS NULL OR NEW.reviewed_at IS NULL
  OR (NEW.status='accepted' AND NEW.receipt_id IS NULL) OR (NEW.status='rejected' AND (NEW.receipt_id IS NOT NULL OR length(trim(COALESCE(NEW.review_reason,'')))<2))
BEGIN SELECT RAISE(ABORT,'invalid payment proof review transition'); END;
CREATE TRIGGER customer_payment_proof_receipt_validate BEFORE UPDATE OF status ON customer_payment_proofs
WHEN NEW.status='accepted' AND NOT EXISTS(SELECT 1 FROM payment_receipts r
  WHERE r.id=NEW.receipt_id AND r.company_id=NEW.company_id AND r.invoice_id=NEW.invoice_id
    AND r.amount_minor=NEW.amount_minor AND r.currency=NEW.currency)
BEGIN SELECT RAISE(ABORT,'accepted proof requires matching posted receipt'); END;
CREATE TRIGGER customer_payment_proof_expiry_delete BEFORE DELETE ON customer_payment_proofs
WHEN OLD.expires_at>strftime('%Y-%m-%dT%H:%M:%fZ','now')
BEGIN SELECT RAISE(ABORT,'payment proofs may only be deleted after expiry'); END;
CREATE TRIGGER customer_payment_proof_review_immutable BEFORE UPDATE ON customer_payment_proofs
WHEN OLD.status<>'pending' AND (NEW.status<>OLD.status OR NEW.receipt_id IS NOT OLD.receipt_id OR NEW.reviewed_by IS NOT OLD.reviewed_by
  OR NEW.review_reason IS NOT OLD.review_reason OR NEW.reviewed_at IS NOT OLD.reviewed_at)
BEGIN SELECT RAISE(ABORT,'payment proof review is immutable'); END;
`;
