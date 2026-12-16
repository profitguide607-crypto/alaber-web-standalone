import 'reflect-metadata';
import { createInterface } from 'node:readline';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../../dist/app.module.js';
import { DatabaseService } from '../../dist/database.service.js';

// Opt-in, isolated cross-runtime identity probe. Not a product entry point.
if (process.env.ALABER_GUEST_HTTP_PROBE !== 'true' || process.env.NODE_ENV !== 'test' ||
    process.env.SQLITE_DATABASE_PATH !== ':memory:' || process.env.EMBEDDED_HOST !== 'false') {
  throw new Error('isolated_guest_http_probe_required');
}
const app = await NestFactory.create(AppModule, new FastifyAdapter(), { logger: false, abortOnError: false });
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
await app.listen(0, '127.0.0.1');
process.stdout.write(JSON.stringify({ event: 'ready', url: (await app.getUrl()) + '/v1' }) + '\n');
const input = createInterface({ input: process.stdin });
input.on('line', async line => {
  if (line === 'inspect') {
    const db = app.get(DatabaseService).database;
    const names = ['orders', 'sales_invoices', 'journal_entries', 'guest_cart_items', 'guest_account_links'];
    const counts = Object.fromEntries(names.map(n => [n, db.prepare(`SELECT count(*) n FROM ${n}`).get().n]));
    process.stdout.write(JSON.stringify({ event: 'inspection', counts,
      principals: Object.fromEntries(['users', 'customers', 'user_company_roles', 'refresh_sessions']
        .map(n => [n, db.prepare(`SELECT count(*) n FROM ${n}`).get().n])),
      linkAudits: db.prepare("SELECT count(*) n FROM audit_log WHERE action='identity.guest_link'").get().n,
      guests: db.prepare('SELECT count(*) n FROM guest_sessions').get().n,
      migrations: db.prepare('SELECT count(*) n FROM schema_migrations').get().n }) + '\n');
  } else if (line === 'expire-guest') {
    app.get(DatabaseService).database.prepare("UPDATE guest_sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
    process.stdout.write(JSON.stringify({ event: 'expired' }) + '\n');
  } else if (line === 'stop') {
    input.close(); await app.close(); process.exit(0);
  }
});
