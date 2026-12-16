import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Logger } from '@nestjs/common';
import { createRuntimePrivacyLogger } from '../dist/http/runtime-privacy-logger.js';

const marker = 'synthetic-private-marker@example.invalid';
test('Nest runtime logging emits fixed diagnostics only', () => {
  const events = [];
  Logger.overrideLogger(createRuntimePrivacyLogger(event => events.push(event)));
  const logger = new Logger(marker);
  try {
    logger.error(new Error(marker), `stack: ${marker}`);
    logger.warn({ private: marker });
    logger.fatal(marker);
    logger.log(marker);
    logger.debug(marker);
    logger.verbose(marker);
    assert.deepEqual(events, [
      'SERVER_RUNTIME_ERROR', 'SERVER_RUNTIME_WARNING', 'SERVER_RUNTIME_FATAL',
    ]);
  } finally {
    Logger.overrideLogger(false);
  }
});

test('production startup failures exit nonzero with a fixed diagnostic', () => {
  for (const settings of [
    { AUTH_JWT_SECRET: marker },
    { AUTH_JWT_SECRET: 'fixture-only-value-at-least-32-bytes-long', CORS_ORIGINS: `https://${marker}` },
  ]) {
    const result = spawnSync(process.execPath, ['--no-warnings', 'dist/main.js'], {
      cwd: new URL('../', import.meta.url),
      env: { ...process.env, NODE_ENV: 'production', ...settings },
      encoding: 'utf8', timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), 'SERVER_STARTUP_FAILED');
  }
});
