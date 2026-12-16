import 'reflect-metadata';

import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';

import { AppModule } from './app.module';
import { DatabaseService } from './database.service';
import { getHttpSecurityConfig, getListenHost } from './http/security-config';
import { installJsonApiSecurityHeaders } from './http/security-headers';
import { installNativeHostQuarantine } from './http/native-host-security';
import { createRuntimePrivacyLogger } from './http/runtime-privacy-logger';
import { assertSecurityEnv } from './http/security-env-guard';
import { logWarn } from './common/privacy-logger';

const production = process.env.NODE_ENV === 'production';

async function bootstrap() {
  if (!process.env.AUTH_JWT_SECRET || Buffer.byteLength(process.env.AUTH_JWT_SECRET) < 32) {
    throw new Error('AUTH_JWT_SECRET must be configured with at least 32 random bytes');
  }
  // R90 / PCM-SEC-01: refuse production start on a missing or weak security flag.
  const envVerdict = assertSecurityEnv(process.env);
  for (const warning of envVerdict.warnings) logWarn('SECURITY_ENV_WARNING', { flag: warning.flag, reason: warning.reason });
  const httpSecurity = getHttpSecurityConfig(process.env);
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: httpSecurity.bodyLimit, logger: false }),
    { rawBody: true, abortOnError: false, ...(production ? { logger: createRuntimePrivacyLogger() } : {}) },
  );
  installJsonApiSecurityHeaders(app.getHttpAdapter().getInstance());
  installNativeHostQuarantine(app.getHttpAdapter().getInstance(), app.get(DatabaseService).database);
  app.enableShutdownHooks();

  app.getHttpAdapter().getInstance().addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:26214400},(_req:any,body:any,done:any)=>done(null,body));
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  app.enableCors(httpSecurity.cors);

  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, getListenHost(process.env));
}

void bootstrap().catch(() => {
  process.stderr.write('SERVER_STARTUP_FAILED\n');
  process.exitCode = 1;
  // Fatal setup failures can leave initialized providers/listeners alive.
  setImmediate(() => process.exit(1));
});
