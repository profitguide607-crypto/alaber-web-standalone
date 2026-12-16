import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Module, ValidationPipe, UnauthorizedException, ForbiddenException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { SyncWaitController } from '../dist/sync/sync-wait.controller.js';
import { SyncService } from '../dist/sync/sync.service.js';
import { AuthService } from '../dist/auth/auth.service.js';
import { AccessTokenGuard } from '../dist/auth/access-token.guard.js';
import { DevicePairingService } from '../dist/devices/device-pairing.service.js';
import { PairedDeviceGuard } from '../dist/devices/paired-device.guard.js';
import { PairingTransportGuard } from '../dist/devices/device-pairing.controller.js';

// Real Nest/Fastify HTTP routing and guards with metadata-only test doubles.
// No real workspace opened, no DB, no commercial requests or transactions.
test('HTTP wait route enforces auth, paired device, TLS and cursor before emitting a hint', async () => {
  let pulls = 0;
  class ProbeModule {}
  Module({ controllers: [SyncWaitController], providers: [
    { provide: SyncService, useValue: { pull(user, query) {
      pulls++;
      assert.equal(user, 'account'); assert.equal(query.deviceId, 'device-1');
      assert.equal(query.limit, 1);
      return { cursor: '99', entities: [{ privatePayload: 'not serialized' }] };
    } } },
    { provide: AuthService, useValue: {
      verifyAccess(token) { if (token !== 'valid') throw new UnauthorizedException(); return { sub: 'account', sid: 'session' }; },
      profile(user) { if (user !== 'account') throw new UnauthorizedException(); },
    } },
    { provide: DevicePairingService, useValue: { verify(user, program, device, token) {
      if (user !== 'account' || program !== 'program' || device !== 'device-1' || token !== 'proof') throw new ForbiddenException();
    } } }, AccessTokenGuard, PairedDeviceGuard, PairingTransportGuard,
  ] })(ProbeModule);
  const app = await NestFactory.create(ProbeModule, new FastifyAdapter(), { logger: false });
  app.setGlobalPrefix('v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  await app.init();
  const http = app.getHttpAdapter().getInstance(); await http.ready();
  const headers = { host: 'localhost:3000', authorization: 'Bearer valid',
    'x-alaber-program': 'program', 'x-alaber-device': 'device-1', 'x-alaber-device-token': 'proof' };
  const url = '/v1/sync/wait?deviceId=device-1&cursor=12';
  try {
    const absent = await http.inject({ method: 'GET', url }); assert.equal(absent.statusCode, 401);
    const invalid = await http.inject({ method: 'GET', url, headers: { ...headers, authorization: 'Bearer invalid' } });
    assert.equal(invalid.statusCode, 401);
    const mismatch = await http.inject({ method: 'GET', url: '/v1/sync/wait?deviceId=other&cursor=12', headers });
    assert.equal(mismatch.statusCode, 403);
    const insecure = await http.inject({ method: 'GET', url, remoteAddress: '192.168.1.20',
      headers: { ...headers, host: '192.168.1.10:3000', 'x-forwarded-proto': 'https' } });
    assert.equal(insecure.statusCode, 403);
    const cursor = await http.inject({ method: 'GET', url: '/v1/sync/wait?deviceId=device-1&cursor=-1', headers });
    assert.equal(cursor.statusCode, 400); assert.equal(pulls, 0);
    const accepted = await http.inject({ method: 'GET', url, headers });
    assert.equal(accepted.statusCode, 200);
    assert.deepEqual(accepted.json(), { changed: true, cursor: '12' });
    assert.equal(accepted.headers['cache-control'], 'no-store'); assert.equal(pulls, 1);
  } finally { await app.close(); }
});
