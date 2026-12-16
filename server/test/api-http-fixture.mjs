import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../dist/app.module.js';
import { getHttpSecurityConfig } from '../dist/http/security-config.js';

process.env.AUTH_JWT_SECRET = 'integration-secret-with-more-than-32-bytes';
process.env.SQLITE_DATABASE_PATH = ':memory:';
const httpSecurity = getHttpSecurityConfig({ NODE_ENV: 'test' });
const app = await NestFactory.create(AppModule, new FastifyAdapter({ bodyLimit: httpSecurity.bodyLimit }), { logger: false, rawBody: true });
app.setGlobalPrefix('v1');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
app.enableCors(httpSecurity.cors);
await app.init();
await app.getHttpAdapter().getInstance().ready();
await app.listen(0, '127.0.0.1');
const address = app.getHttpServer().address();
const base = `http://127.0.0.1:${address.port}/v1`;


async function request(path, options = {}) {
  const headers={...options.headers};
  if(options.body!==undefined) headers['content-type']='application/json';
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers,
  });
  const raw = await response.text();
  const body = response.headers.get('content-type')?.startsWith('text/csv')
    ? raw
    : JSON.parse(raw);
  return { response, body };
}

export { app, base, request };
