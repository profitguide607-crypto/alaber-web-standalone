import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { invoiceLineAmounts } from '../dist/accounting/sales.service.js';

test('invoice lines preserve immutable source totals and derive net amounts for inclusive and exclusive tax', () => {
  assert.deepEqual(invoiceLineAmounts(12_000, 10_000, 1_000, true), {
    lineTotalMinor: 12_000,
    netLineTotalMinor: 9_000,
  });
  assert.deepEqual(invoiceLineAmounts(12_000, 10_000, 1_000, false), {
    lineTotalMinor: 12_000,
    netLineTotalMinor: 10_000,
  });
});

test('manual invoice creation rejects zero-value invoices and UI does not offer free invoices', () => {
  const service = readFileSync(new URL('../src/accounting/sales.service.ts', import.meta.url), 'utf8');
  const screen = readFileSync(new URL('../../app/lib/features/accounting/manual_sales_screen.dart', import.meta.url), 'utf8');
  assert.match(service, /if\(subtotal===0\) throw new BadRequestException\('Zero-value manual invoices are not supported/);
  assert.match(screen, /lines\.every\(\(line\) => line\['unitPriceMinor'\] == 0\)/);
  assert.match(screen, /الفاتورة المجانية غير مدعومة/);
});
