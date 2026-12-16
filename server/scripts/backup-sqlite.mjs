import { resolve } from 'node:path';
import { createSqliteSnapshot } from './sqlite-snapshot.mjs';

process.umask(0o077);

const args = process.argv.slice(2);
const allowPlaintextLocal = args.includes('--allow-plaintext-local');
const positional = args.filter((argument) => argument !== '--allow-plaintext-local');
if (!allowPlaintextLocal || !['development', 'test'].includes(process.env.NODE_ENV)) {
  throw new Error(
    'Plaintext backup is restricted to explicit development/test use; use db:backup:retain with an encryption key outside those modes',
  );
}

const source = resolve(positional[0] ?? process.env.SQLITE_DATABASE_PATH ?? './data/alaber.sqlite');
const destination = resolve(
  positional[1] ?? `./backups/alaber-${new Date().toISOString().replaceAll(':', '-')}.sqlite`,
);
console.log(JSON.stringify(createSqliteSnapshot(source, destination)));
