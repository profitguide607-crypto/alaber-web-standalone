import assert from 'node:assert/strict';
import { test } from 'node:test';
import { csv } from '../dist/accounting/reporting.controller.js';

test('CSV quotes cells and neutralizes formula-like untrusted strings without altering numeric values', () => {
  const result = csv(['value'], [
    { value: '=HYPERLINK("https://example.test")' },
    { value: '  @SUM(A1:A2)' },
    { value: 'plain, text' },
    { value: -250 },
  ]);
  assert.equal(
    result,
    '"value"\n"\'=HYPERLINK(""https://example.test"")"\n"\'  @SUM(A1:A2)"\n"plain, text"\n"-250"\n',
  );
});
