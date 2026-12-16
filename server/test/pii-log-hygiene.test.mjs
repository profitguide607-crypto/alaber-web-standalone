import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
const SRC = resolve(here, '../src');
const lineOf = (file, marker) => {
  const line = readFileSync(resolve(here, '..', file), 'utf8').split('\n').find((l) => l.includes(marker));
  assert.ok(line, `${marker} must exist in ${file}`);
  return line;
};
const walk = (dir, out = []) => {
  for (const e of readdirSync(dir)) {
    const p = `${dir}/${e}`;
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
};
test('dev OTP diagnostic never prints the raw code', () => {
  const line = lineOf('src/messaging/engine/chat-local-identity.ts', 'ALABER_LOCAL_OTP');
  assert.doesNotMatch(line, /[{,]\s*code\s*[,}]/);
  assert.match(line, /redacted_code/);
});
test('dev OTP diagnostic stays gated by development AND an explicit flag', () => {
  const line = lineOf('src/messaging/engine/chat-local-identity.ts', 'ALABER_LOCAL_OTP');
  assert.match(line, /NODE_ENV==='development'/);
  assert.match(line, /CHAT_DEV_OTP_CONSOLE==='true'/);
});
test('every TypeScript source file is really scanned (no vacuous pass)', () => {
  const files = walk(SRC);
  assert.ok(files.length > 100, `expected >100 sources, got ${files.length}`);
  assert.ok(files.some((f) => f.endsWith('chat-local-identity.ts')));
});
test('no logging site interpolates a PII or credential field', () => {
  const offenders = [];
  for (const f of walk(SRC)) {
    readFileSync(f, 'utf8').split('\n').forEach((l, i) => {
      if (!/(console|logger)\.(log|info|warn|error|debug)/.test(l)) return;
      if (/(phone|email|national|display_name|password|token)/i.test(l) && /JSON\.stringify|customer|user/i.test(l)) {
        offenders.push(`${f.replace(SRC, 'src')}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});
