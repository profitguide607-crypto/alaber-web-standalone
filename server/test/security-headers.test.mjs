import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FLUTTER_WEB_CSP,
  buildSecurityHeaders,
  contentSecurityPolicyFor,
  installJsonApiSecurityHeaders,
} from '../dist/http/security-headers.js';

test('emits the full baseline header set on every response', async () => {
  const headers = buildSecurityHeaders({ hsts: false });
  for (const name of [
    'X-Content-Type-Options',
    'X-Frame-Options',
    'Referrer-Policy',
    'Cross-Origin-Opener-Policy',
    'Cross-Origin-Resource-Policy',
    'Permissions-Policy',
    'Content-Security-Policy',
  ]) {
    assert.ok(headers[name], `missing ${name}`);
  }
  assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  assert.equal(headers['X-Frame-Options'], 'DENY');
  assert.equal(headers['Referrer-Policy'], 'no-referrer');
});

test('never sends HSTS outside production to avoid poisoning localhost', () => {
  assert.equal(buildSecurityHeaders({ hsts: false })['Strict-Transport-Security'], undefined);
  assert.equal(
    buildSecurityHeaders({ hsts: true })['Strict-Transport-Security'],
    'max-age=31536000; includeSubDomains',
  );
});

test('locks down every powerful browser capability asked about in the audit', () => {
  const policy = buildSecurityHeaders({ hsts: false })['Permissions-Policy'];
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'accelerometer']) {
    assert.match(policy, new RegExp(`${feature}=\\(\\)`), `${feature} must be disabled`);
  }
});

test('the API policy forbids document, script, font and image loading', () => {
  const csp = contentSecurityPolicyFor();
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.doesNotMatch(csp, /unsafe-eval|unsafe-inline/);
});

test('report-only mode keeps the same policy but does not enforce it', () => {
  const headers = buildSecurityHeaders({ hsts: false, reportOnly: true });
  assert.equal(headers['Content-Security-Policy'], undefined);
  assert.equal(headers['Content-Security-Policy-Report-Only'], contentSecurityPolicyFor());
});

test('the Flutter Web policy allows wasm only where SQLite needs it', () => {
  assert.match(FLUTTER_WEB_CSP, /script-src 'self' 'wasm-unsafe-eval'/);
  // The bare token 'unsafe-eval' must never appear; only the wasm-scoped one.
  assert.equal(FLUTTER_WEB_CSP.includes("'unsafe-eval'"), false);
  assert.match(FLUTTER_WEB_CSP, /object-src 'none'/);
  assert.match(FLUTTER_WEB_CSP, /frame-ancestors 'none'/);
});

test('applies headers through the fastify onSend hook', async () => {
  const applied = new Map();
  const hooks = [];
  const fake = {
    addHook: (name, handler) => {
      assert.equal(name, 'onSend');
      hooks.push(handler);
    },
  };
  installJsonApiSecurityHeaders(fake, { hsts: true });
  assert.equal(hooks.length, 1);
  const reply = { header: (name, value) => applied.set(name, value) };
  const payload = await hooks[0]({}, reply, '{"ok":true}');
  assert.equal(payload, '{"ok":true}');
  assert.equal(applied.size, 8);
  assert.ok(applied.get('Strict-Transport-Security'));
  assert.ok(applied.get('Content-Security-Policy'));
});
