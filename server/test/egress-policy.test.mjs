import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import {
  createPinnedLookup,
  isPublicAddress,
  parsePublicHttpsUrl,
  requestPublicHttps,
  resolvePublicAddress,
} from '../dist/security/egress-policy.js';

const privateAddresses = [
  '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254',
  '172.16.0.1', '172.31.255.254', '192.0.0.1', '192.0.2.4', '192.88.99.1',
  '192.168.1.1', '198.18.0.1', '198.51.100.3', '203.0.113.9', '224.0.0.1', '240.0.0.1',
  '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', 'fc00::1', 'fd00::1',
  'fe80::1', 'ff02::1', '2001:db8::1', '2002:0808:0808::1', '3fff::1', '5f00::1',
];

function fakeRuntime({ statusCode = 200, body = '{}', address = '93.184.216.34' } = {}) {
  let requestOptions;
  let requests = 0;
  const runtime = {
    resolve: async () => [{ address, family: 4 }],
    request: (options, callback) => {
      requestOptions = options;
      requests += 1;
      const request = new EventEmitter();
      request.write = () => true;
      request.end = () => {
        const response = Readable.from([Buffer.from(body)]);
        response.statusCode = statusCode;
        response.headers = {};
        queueMicrotask(() => callback(response));
      };
      return request;
    },
  };
  return { runtime, get requestOptions() { return requestOptions; }, get requests() { return requests; } };
}

test('public-address classifier denies private, metadata, mapped, reserved and special-use ranges', () => {
  for (const address of privateAddresses) assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  assert.equal(isPublicAddress('not-an-ip'), false);
});

test('URL parser rejects non-HTTPS, credentials, local names, fragments and unapproved hosts', () => {
  assert.throws(() => parsePublicHttpsUrl('http://example.com'), (error) => error.reason === 'https_required');
  assert.throws(() => parsePublicHttpsUrl('https://user:secret@example.com'), (error) => error.reason === 'credentials_not_allowed');
  assert.throws(() => parsePublicHttpsUrl('https://localhost'), (error) => error.reason === 'private_address');
  assert.throws(() => parsePublicHttpsUrl('https://api.localhost'), (error) => error.reason === 'private_address');
  assert.throws(() => parsePublicHttpsUrl('https://store.local'), (error) => error.reason === 'private_address');
  assert.throws(() => parsePublicHttpsUrl('https://example.com/#fragment'), (error) => error.reason === 'fragment_not_allowed');
  assert.throws(() => parsePublicHttpsUrl('https://api.example.test', { requireAllowlist: true }), (error) => error.reason === 'allowlist_required');
  assert.throws(() => parsePublicHttpsUrl('https://api.example.test', { allowedHosts: 'other.example.test', requireAllowlist: true }), (error) => error.reason === 'host_not_allowed');
  assert.equal(parsePublicHttpsUrl('https://api.example.test/v1', { allowedHosts: 'API.EXAMPLE.TEST', requireAllowlist: true }).hostname, 'api.example.test');
  assert.throws(() => parsePublicHttpsUrl('https://127.0.0.1'), (error) => error.reason === 'private_address');
  assert.throws(() => parsePublicHttpsUrl('https://[::ffff:127.0.0.1]'), (error) => error.reason === 'private_address');
});

test('DNS resolution fails closed if any answer is private and selects a pinned public address otherwise', async () => {
  const safe = await resolvePublicAddress('api.example.test', async () => [
    { address: '2606:4700:4700::1111', family: 6 },
    { address: '93.184.216.34', family: 4 },
  ]);
  assert.deepEqual(safe, { address: '93.184.216.34', family: 4 });
  await assert.rejects(
    () => resolvePublicAddress('rebind.example.test', async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]),
    (error) => error.reason === 'private_address',
  );
  await assert.rejects(() => resolvePublicAddress('unresolved.example.test', async () => []), (error) => error.reason === 'dns_failed');
});

test('DNS lookup deadline fails closed when a resolver stalls', async () => {
  await assert.rejects(
    () => resolvePublicAddress('slow.example.test', async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return [{ address: '93.184.216.34', family: 4 }];
    }, 5),
    (error) => error.reason === 'timeout',
  );
});

test('request uses the exact resolved address for the TLS socket and does not resolve again', async () => {
  const fake = fakeRuntime({ body: '{"ok":true}' });
  const response = await requestPublicHttps('https://api.example.test/v1/check', {
    method: 'POST', body: '{"x":1}', allowedHosts: 'api.example.test', requireAllowlist: true,
  }, fake.runtime);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.toString(), '{"ok":true}');
  assert.equal(fake.requests, 1);
  assert.equal(fake.requestOptions.servername, 'api.example.test');
  assert.equal(fake.requestOptions.rejectUnauthorized, true);
  assert.equal(fake.requestOptions.agent, false);
  const pinned = await new Promise((resolve, reject) => {
    fake.requestOptions.lookup('api.example.test', { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses));
  });
  assert.deepEqual(pinned, [{ address: '93.184.216.34', family: 4 }]);
});

test('request rejects before DNS/socket for disallowed hosts and oversized request bodies', async () => {
  let resolved = 0;
  let opened = 0;
  const runtime = {
    resolve: async () => { resolved += 1; return [{ address: '93.184.216.34', family: 4 }]; },
    request: () => { opened += 1; throw new Error('unexpected network'); },
  };
  await assert.rejects(() => requestPublicHttps('https://evil.example.test', {
    allowedHosts: 'trusted.example.test', requireAllowlist: true,
  }, runtime), (error) => error.reason === 'host_not_allowed');
  await assert.rejects(() => requestPublicHttps('https://trusted.example.test', {
    allowedHosts: 'trusted.example.test', requireAllowlist: true, method: 'POST', body: '12345', maxRequestBytes: 4,
  }, runtime), (error) => error.reason === 'request_too_large');
  assert.equal(resolved, 0);
  assert.equal(opened, 0);
});

test('response body cap rejects oversized provider payloads and redirects remain ordinary non-followed responses', async () => {
  const oversized = fakeRuntime({ body: '12345' });
  await assert.rejects(() => requestPublicHttps('https://api.example.test/data', {
    allowedHosts: 'api.example.test', requireAllowlist: true, maxResponseBytes: 4,
  }, oversized.runtime), (error) => error.reason === 'response_too_large');
  const redirect = fakeRuntime({ statusCode: 302, body: '' });
  const response = await requestPublicHttps('https://api.example.test/data', {
    allowedHosts: 'api.example.test', requireAllowlist: true,
  }, redirect.runtime);
  assert.equal(response.statusCode, 302);
  assert.equal(redirect.requests, 1);
});

test('request deadline aborts a response whose body stalls after headers', async () => {
  const runtime = {
    resolve: async () => [{ address: '93.184.216.34', family: 4 }],
    request: (options, callback) => {
      const request = new EventEmitter();
      request.write = () => true;
      request.end = () => {
        let sent = false;
        const response = new Readable({ read() {
          if (!sent) { sent = true; this.push(Buffer.from('partial')); }
        } });
        response.statusCode = 200;
        response.headers = {};
        options.signal.addEventListener('abort', () => response.destroy(new Error('simulated request timeout')), { once: true });
        queueMicrotask(() => callback(response));
      };
      return request;
    },
  };
  const keepLoopAlive = setTimeout(() => {}, 100);
  try {
    await assert.rejects(() => requestPublicHttps('https://api.example.test/slow', {
      allowedHosts: 'api.example.test', requireAllowlist: true, timeoutMs: 25, dnsTimeoutMs: 10,
    }, runtime), /simulated request timeout/);
  } finally {
    clearTimeout(keepLoopAlive);
  }
});

test('pinned lookup supports single-address and all-address Node lookup contracts', async () => {
  const lookup = createPinnedLookup('8.8.8.8');
  const single = await new Promise((resolve, reject) => lookup('host.example', (error, address, family) => error ? reject(error) : resolve({ address, family })));
  assert.deepEqual(single, { address: '8.8.8.8', family: 4 });
  const all = await new Promise((resolve, reject) => lookup('host.example', { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses)));
  assert.deepEqual(all, [{ address: '8.8.8.8', family: 4 }]);
});
