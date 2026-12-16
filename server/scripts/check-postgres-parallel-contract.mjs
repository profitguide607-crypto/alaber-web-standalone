import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'src', 'migrations');
const databaseService = await readFile(join(root, 'src', 'database.service.ts'), 'utf8');
const manifest = JSON.parse(await readFile(join(root, 'src', 'postgres', 'migration-manifest.json'), 'utf8'));
const names = (await readdir(migrationsDir))
  .filter(name => /^\d{3}_[a-z0-9_]+\.ts$/.test(name))
  .sort();

const expectedCount = 84;
if (names.length !== expectedCount || manifest.migrations.length !== expectedCount) {
  throw new Error(`Expected ${expectedCount} migrations and manifest entries`);
}
const registeredIds = [...databaseService.matchAll(/\{ id: '([^']+)', sql:/g)].map(match => match[1]);
if (registeredIds.length !== expectedCount) throw new Error('DatabaseService migration registry count drifted');

for (const [index, filename] of names.entries()) {
  const expectedId = `${String(index + 1).padStart(3, '0')}_${filename.slice(4, -3)}`;
  const id = filename.slice(0, -3);
  if (id !== expectedId || registeredIds[index] !== id) {
    throw new Error(`Migration sequence is not contiguous at ${filename}`);
  }
  const source = await readFile(join(migrationsDir, filename), 'utf8');
  const sourceSha256 = createHash('sha256').update(source).digest('hex');
  const entry = manifest.migrations[index];
  if (entry.ordinal !== index + 1 || entry.id !== id || entry.sourceSha256 !== sourceSha256) {
    throw new Error(`Migration manifest drift detected at ${id}; regenerate it intentionally`);
  }
}

if (!databaseService.includes("from 'node:sqlite'")) {
  throw new Error('SQLite source-of-truth contract changed: DatabaseService no longer imports node:sqlite');
}
if (databaseService.includes('POSTGRES_DATABASE_URL') || databaseService.includes('DATABASE_URL')) {
  throw new Error('PostgreSQL configuration leaked into the SQLite DatabaseService');
}

console.log(JSON.stringify({
  status: 'ok',
  sqliteSourceOfTruth: true,
  postgresParallel: true,
  migrationCount: names.length,
  firstMigration: names[0].slice(0, -3),
  lastMigration: names.at(-1).slice(0, -3),
}));
