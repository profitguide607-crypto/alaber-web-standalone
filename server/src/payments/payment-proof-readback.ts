import type { DatabaseSync } from 'node:sqlite';

/** One read-only statement; not bank evidence and never a reconciliation write. */
export function readPaymentProofLinks(db: DatabaseSync, company: string, proof: string) {
  return db.prepare(`SELECT
    p.id AS proof_id,p.company_id,p.invoice_id,p.customer_id,p.method_id,
    p.submitted_by,p.status AS proof_status,p.receipt_id,p.reviewed_by,p.reviewed_at,p.review_reason,
    p.amount_minor,p.currency,m.transfer_type AS method,
    m.bank_account_id AS destination_bank_id,m.wallet_account_id AS destination_wallet_id,
    r.id AS linked_receipt_id,r.company_id AS receipt_company_id,r.invoice_id AS receipt_invoice_id,
    r.customer_id AS receipt_customer_id,r.amount_minor AS receipt_amount_minor,
    r.currency AS receipt_currency,r.method AS receipt_method,r.receipt_number,
    r.idempotency_key,r.received_by,r.bank_account_id,r.wallet_account_id,r.journal_entry_id,
    j.id AS linked_journal_id,j.company_id AS journal_company_id,j.currency AS journal_currency,
    j.status AS journal_status,j.source_type,j.source_id,j.posted_by,
    (SELECT SUM(l.debit_minor) FROM journal_lines l WHERE l.journal_entry_id=j.id AND l.company_id=p.company_id) AS total_debit_minor,
    (SELECT SUM(l.credit_minor) FROM journal_lines l WHERE l.journal_entry_id=j.id AND l.company_id=p.company_id) AS total_credit_minor
    FROM customer_payment_proofs p
    LEFT JOIN customer_payment_methods m ON m.id=p.method_id AND m.company_id=p.company_id
    LEFT JOIN payment_receipts r ON r.id=p.receipt_id AND r.company_id=p.company_id
    LEFT JOIN journal_entries j ON j.id=r.journal_entry_id AND j.company_id=p.company_id
    WHERE p.company_id=? AND p.id=?`).get(company, proof);
}
