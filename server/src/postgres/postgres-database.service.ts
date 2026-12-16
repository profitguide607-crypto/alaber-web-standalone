import { Injectable, OnModuleDestroy } from '@nestjs/common';

import { readPostgresConfig } from './postgres-config';
import { POSTGRES_MIGRATIONS } from './postgres-migrations';
import { PostgresMigrationRunner } from './postgres-migration-runner';

@Injectable()
export class PostgresDatabaseService implements OnModuleDestroy {
  private readonly runner = new PostgresMigrationRunner(POSTGRES_MIGRATIONS, readPostgresConfig());

  get configured(): boolean {
    return this.runner.configured;
  }

  async migrate() {
    return this.runner.migrate();
  }

  async health(): Promise<boolean> {
    return this.runner.health();
  }

  async onModuleDestroy(): Promise<void> {
    await this.runner.close();
  }
}
