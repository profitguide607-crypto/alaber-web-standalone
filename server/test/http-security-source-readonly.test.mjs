import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Executes only pure current-source configuration functions; no build, server,
// DB, API, business records, or stale dist/ artifacts are involved.
function sourceModule(file) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const module = { exports: {} };
  new Function('module', 'exports', code)(module, module.exports);
  return module.exports;
}
const { getHttpSecurityConfig } = sourceModule('../src/http/security-config.ts');
const { buildSecurityHeaders } = sourceModule('../src/http/security-headers.ts');

test('production requires explicit origins and rejects insecure external HTTP', () => {
  assert.throws(() => getHttpSecurityConfig({ NODE_ENV:'production' }), /CORS_ORIGINS/);
  assert.throws(() => getHttpSecurityConfig({ NODE_ENV:'production', CORS_ORIGINS:'http://app.example' }), /HTTPS/);
});
test('CORS forbids wildcard opaque schemes userinfo paths query and fragments', () => {
  for (const origin of ['*','null','https://*.example','file:///x','https://user:pw@app.example',
    'https://app.example/path','https://app.example?token=x','https://app.example#x']) {
    assert.throws(() => getHttpSecurityConfig({NODE_ENV:'production',CORS_ORIGINS:origin}), /CORS_ORIGINS/);
  }
});
test('normalizes and deduplicates exact origins while preserving loopback local deployment', () => {
  const result=getHttpSecurityConfig({NODE_ENV:'production',CORS_ORIGINS:'https://app.example/, https://app.example, http://127.0.0.1:5173'});
  assert.deepEqual(result.cors.origin,['https://app.example','http://127.0.0.1:5173']);
  assert.equal(result.cors.credentials,false);
});
test('current server source emits enforced CSP nosniff frame denial and production HSTS', () => {
  const result=buildSecurityHeaders({hsts:true});
  assert.equal(result['X-Content-Type-Options'],'nosniff');
  assert.equal(result['X-Frame-Options'],'DENY');
  assert.match(result['Content-Security-Policy'],/default-src 'none'/);
  assert.match(result['Strict-Transport-Security'],/max-age=31536000/);
});
