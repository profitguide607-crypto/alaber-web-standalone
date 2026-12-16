import { Controller, Get, Inject } from '@nestjs/common';

import { DatabaseService } from './database.service';

@Controller('health')
export class HealthController {
  constructor(@Inject(DatabaseService) private readonly database: DatabaseService) {}

  @Get()
  check() {
    return {
      service: 'alaber-api',
      status: this.database.health() ? 'ok' : 'degraded',
      database: 'sqlite',
      ...(process.env.EMBEDDED_HOST === 'true' ? {
        nativeHost: { launchProof: process.env.HOST_LAUNCH_PROOF, authorityReady: false,
          ...(process.env.EMBEDDED_MOBILE_HOST === 'true' ? { runtime: { version: process.version,
            mobile: (process.versions as Record<string,string>).mobile, platform: process.platform, arch: process.arch } } : {}),
        },
      } : {}),
      timestamp: new Date().toISOString(),
    };
  }
}
