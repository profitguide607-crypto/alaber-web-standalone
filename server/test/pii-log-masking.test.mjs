// R90 / PCM-SEC-01 — D-01: the unified logger must mask PII, and no source file
// may bypass it. Both halves are asserted: the scan proves its own coverage
// (files.length > 100) so this test can never pass vacuously.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { maskPII, maskPhone, maskEmail, serializeForLog, logAt } from '../dist/common/privacy-logger.js';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../src');
const walk = (dir, out = []) => {
  for (const entry of readdirSync(dir)) {
    const path = `${dir}/${entry}`;
    if (statSync(path).isDirectory()) walk(path, out);
    else if (path.endsWith('.ts')) out.push(path);
  }
  return out;
};
const sources = walk(SRC);
const rel = (file) => file.replace(`${SRC}/`, 'src/');

test('the scan really covers the source tree', () => {
  assert.ok(sources.length > 100, `expected >100 sources, got ${sources.length}`);
  assert.ok(sources.some((f) => rel(f) === 'src/common/privacy-logger.ts'));
});

test('no source file calls console.* or a Nest Logger directly', () => {
  const offenders = [];
  for (const file of sources) {
    if (rel(file) === 'src/common/privacy-logger.ts') continue; // the single permitted sink
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/console\.(log|info|warn|error|debug|trace)\s*\(/.test(line)) offenders.push(`${rel(file)}:${i + 1} console`);
      if (/new Logger\(/.test(line)) offenders.push(`${rel(file)}:${i + 1} new Logger`);
      if (/this\.logger\.(log|info|warn|error|debug|fatal)\s*\(/.test(line)) offenders.push(`${rel(file)}:${i + 1} this.logger`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('a payload carrying PII comes out masked and keeps its shape', () => {
  const masked = maskPII({
    phone: '966512345678',
    email: 'customer.private@example.com',
    display_name: 'محمد عبدالله',
    address_line: 'شارع الستين، صنعاء',
    token: 'eyJhbGciOiJIUzI1NiJ9.secret.payload',
    note: { code: '483920', pepper: 'pepper-value-1234' },
    orderId: 'ord-1234',
    amountMinor: 25000,
  });
  assert.equal(masked.phone, '9665****678');
  assert.equal(masked.email, 'c***@example.com');
  // Shape-preserving markers: exact length is asserted structurally, the value never leaks.
  for (const field of [masked.display_name, masked.address_line, masked.token, masked.note.code, masked.note.pepper]) {
    assert.match(field, /^\[redacted:\d+\]$/);
  }
  assert.equal(masked.display_name.includes('محمد'), false);
  assert.equal(masked.address_line.includes('الستين'), false);
  assert.equal(masked.token.includes('secret'), false);
  // Non-PII survives untouched, so correlation is still possible.
  assert.equal(masked.orderId, 'ord-1234');
  assert.equal(masked.amountMinor, 25000);
  assert.equal(JSON.stringify(masked).includes('966512345678'), false);
  assert.equal(JSON.stringify(masked).includes('customer.private@example.com'), false);
  assert.equal(JSON.stringify(masked).includes('483920'), false);
});

test('a clean payload passes through unchanged', () => {
  const clean = { event: 'SERVER_STARTUP_OK', port: 3000, nested: { flag: true }, list: [1, 2, 3] };
  assert.deepEqual(maskPII(clean), clean);
  assert.equal(serializeForLog('SERVER_STARTUP_FAILED'), 'SERVER_STARTUP_FAILED');
});

test('free text is masked in place without destroying the message', () => {
  const line = serializeForLog('login failed for customer.private@example.com at +966512345678');
  assert.equal(line.includes('customer.private@example.com'), false);
  assert.equal(line.includes('966512345678'), false);
  assert.match(line, /^login failed for c\*\*\*@example\.com at 9665\*\*\*\*678$/);
  assert.equal(maskPhone('966512345678'), '9665****678');
  assert.equal(maskEmail('a@b.co'), 'a***@b.co');
});

test('every log level writes through the masking sink', () => {
  const written = [];
  const original = process.stderr.write.bind(process.stderr);
  process.stderr.write = (chunk) => { written.push(String(chunk)); return true; };
  try {
    logAt('error', 'OTP failed for 966512345678', { email: 'x@y.zz' });
    logAt('info', 'plain message');
  } finally {
    process.stderr.write = original;
  }
  assert.equal(written.length, 2);
  assert.equal(written[0].includes('966512345678'), false);
  assert.equal(written[0].includes('x@y.zz'), false);
  assert.match(written[0], /^OTP failed for 9665\*\*\*\*678 \{/);
  assert.equal(written[1], 'plain message\n');
});
