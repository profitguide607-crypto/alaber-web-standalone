import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsDir = join(root, 'src', 'migrations');
const output = join(root, 'src', 'postgres', 'migration-manifest.json');
const filenames = (await readdir(migrationsDir))
  .filter(name => /^\d{3}_[a-z0-9_]+\.ts$/.test(name))
  .sort();
const migrations = [];
for (const [index, filename] of filenames.entries()) {
  const source = await readFile(join(migrationsDir, filename));
  migrations.push({
    ordinal: index + 1,
    id: filename.slice(0, -3),
    sourceSha256: createHash('sha256').update(source).digest('hex'),
  });
}
await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify({ version: 1, source: 'server/src/migrations', migrations }, null, 2)}\n`);
console.log(`Wrote ${migrations.length} entries to ${output}`);
