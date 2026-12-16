import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { DatabaseService, MIGRATION_MANIFEST } from '../dist/database.service.js';
import { installNativeHostQuarantine } from '../dist/http/native-host-security.js';

// Real application DI/schema boot and read-only HTTP rejection. No users or
// transactions created through API/SQL, no existing workspace or business test.
test('full AppModule boots with the additive wait controller; private authority stays quarantined', async () => {
  const keys = ['SQLITE_DATABASE_PATH', 'AUTH_JWT_SECRET', 'EMBEDDED_HOST', 'HOST', 'HOST_LAUNCH_PROOF', 'REQUIRE_PAIRED_DEVICES'];
  const before = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { SQLITE_DATABASE_PATH: ':memory:', AUTH_JWT_SECRET: randomBytes(48).toString('hex'),
    EMBEDDED_HOST: 'true', HOST: '127.0.0.1', HOST_LAUNCH_PROOF: randomBytes(32).toString('hex'), REQUIRE_PAIRED_DEVICES: 'true' });
  let app;
  try {
    app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false, abortOnError: false });
    app.setGlobalPrefix('v1');
    const http = app.getHttpAdapter().getInstance();
    installNativeHostQuarantine(http);
    await app.init(); await http.ready();
    const health = await http.inject({ method: 'GET', url: '/v1/health' });
    assert.equal(health.statusCode, 200);
    const wait = await http.inject({ method: 'GET', url: '/v1/sync/wait?deviceId=untrusted&cursor=0' });
    assert.equal(wait.statusCode, 423);
    assert.equal(wait.json().code, 'embedded_authority_binding_required');
    const db = app.get(DatabaseService).database;
    for (const table of ['orders', 'sales_invoices', 'journal_entries']) {
      assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
    }
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    const applied = db.prepare('SELECT id FROM schema_migrations ORDER BY rowid').all().map(row => row.id);
    assert.deepEqual(applied, MIGRATION_MANIFEST.map(row => row.id));
    assert.ok(applied.includes('083_native_definition_reconciliation'),'083 applies automatically since round 78');
  } finally {
    if (app) await app.close();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
