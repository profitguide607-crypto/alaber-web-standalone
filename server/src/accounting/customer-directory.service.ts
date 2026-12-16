import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { AccountingService } from './accounting.service';

@Injectable()
export class CustomerDirectoryService {
  constructor(
    private readonly store: DatabaseService,
    private readonly accounting: AccountingService,
  ) {}

  list(userId: string, companyId: string, query = '', requestedLimit?: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'accounting:read');
    const search = query.trim();
    if (search.length > 100) throw new BadRequestException('Search must be 100 characters or fewer');
    if (requestedLimit !== undefined && !/^\d{1,3}$/.test(requestedLimit)) {
      throw new BadRequestException('limit must be an integer between 1 and 100');
    }
    const limit = requestedLimit === undefined ? 50 : Number(requestedLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new BadRequestException('limit must be an integer between 1 and 100');
    }
    const escaped = search.replace(/[\\%_]/g, (character) => `\\${character}`);
    return this.store.database.prepare(`
      SELECT c.id,c.display_name,c.email,c.phone,c.customer_type,c.credit_status
      FROM customers c
      WHERE c.company_id=? AND c.is_active=1
        AND (c.user_id IS NULL OR EXISTS (
          SELECT 1 FROM user_company_access access
          WHERE access.user_id=c.user_id AND access.company_id=c.company_id
        ) OR EXISTS (
          SELECT 1 FROM sales_invoices invoice
          WHERE invoice.customer_id=c.id AND invoice.company_id=c.company_id
        ))
        AND (?='' OR c.display_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR c.email LIKE ? ESCAPE '\\' COLLATE NOCASE
          OR c.phone LIKE ? ESCAPE '\\' COLLATE NOCASE)
      ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?
    `).all(companyId, search, `%${escaped}%`, `%${escaped}%`, `%${escaped}%`, limit);
  }

  statement(userId: string, companyId: string, customerId: string, from: string, to: string) {
    this.accounting.assertCompanyPermission(userId, companyId, 'accounting:read');
    this.assertDateRange(from, to);
    const db = this.store.database;
    const customer = db.prepare(`
      SELECT c.id,c.display_name,c.customer_type,c.credit_status
      FROM customers c WHERE c.id=? AND c.company_id=? AND c.is_active=1
        AND (c.user_id IS NULL OR EXISTS (
          SELECT 1 FROM user_company_access access
          WHERE access.user_id=c.user_id AND access.company_id=c.company_id
        ) OR EXISTS (
          SELECT 1 FROM sales_invoices invoice
          WHERE invoice.customer_id=c.id AND invoice.company_id=c.company_id
        ))
    `).get(customerId, companyId) as {
      id: string;
      display_name: string;
      customer_type: string;
      credit_status: string;
    } | undefined;
    if (!customer) throw new NotFoundException('Customer not found');
    const account = db.prepare(`SELECT receivable_account_id FROM customers WHERE id=? AND company_id=?`)
      .get(customerId, companyId) as { receivable_account_id: string };
    const opening = db.prepare(`
      SELECT COALESCE(sum(l.debit_minor-l.credit_minor),0) AS amount
      FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.company_id=? AND l.account_id=? AND e.status='posted' AND date(e.occurred_at)<?
    `).get(companyId, account.receivable_account_id, from) as { amount: number };
    const rows = db.prepare(`
      SELECT e.id AS journal_id,e.entry_number,e.occurred_at,e.description,
        l.debit_minor,l.credit_minor
      FROM journal_lines l JOIN journal_entries e ON e.id=l.journal_entry_id
      WHERE l.company_id=? AND l.account_id=? AND e.status='posted'
        AND date(e.occurred_at) BETWEEN ? AND ?
      ORDER BY e.occurred_at,e.entry_number,l.id
    `).all(companyId, account.receivable_account_id, from, to) as Array<{
      journal_id: string;
      entry_number: string;
      occurred_at: string;
      description: string;
      debit_minor: number;
      credit_minor: number;
    }>;
    const debitMinor = rows.reduce((total, row) => total + row.debit_minor, 0);
    const creditMinor = rows.reduce((total, row) => total + row.credit_minor, 0);
    const openingBalanceMinor = opening.amount;
    return {
      customer,
      from,
      to,
      openingBalanceMinor,
      rows,
      totalDebitMinor: debitMinor,
      totalCreditMinor: creditMinor,
      closingBalanceMinor: openingBalanceMinor + debitMinor - creditMinor,
    };
  }

  private assertDateRange(from: string, to: string) {
    const valid = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const date = new Date(`${value}T00:00:00.000Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
    };
    if (!valid(from) || !valid(to) || from > to) {
      throw new BadRequestException('A valid date range with from <= to is required');
    }
  }
}
