import { createHash, randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import { mkdirSync, readFileSync, writeFileSync, openSync, closeSync, lstatSync, realpathSync, chmodSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';

// Private native bootstrap, not a second implementation of the server.
// stdin is provided by the owning app; never accept launch secrets on argv.
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const input = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('host_configuration_timeout')), 10000);
  lines.once('line', (line) => { clearTimeout(timeout); resolve(line); });
  lines.once('close', () => { clearTimeout(timeout); reject(new Error('host_parent_closed')); });
});
if (Buffer.byteLength(input) > 8192) throw new Error('host_configuration_too_large');
const config = JSON.parse(input);
// Closing the parent-owned pipe stops the server, including parent crashes.
lines.on('close', () => process.kill(process.pid, 'SIGTERM'));
if (config.schema !== 1 || !/^[a-f0-9]{64}$/.test(config.launchNonce ?? '') ||
    !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535 ||
    !config.dataDirectory || !config.workspaceId || config.workspaceId.length > 160) {
  throw new Error('host_configuration_invalid');
}
const data = resolve(config.dataDirectory);
mkdirSync(data, { recursive: true, mode: 0o700 });
if (lstatSync(data).isSymbolicLink() || realpathSync(data) !== data) throw new Error('unsafe_host_directory');
if (process.platform !== 'win32') chmodSync(data, 0o700);
const bindingPath = join(data, 'workspace-binding.json');
let binding;
try {
  binding = JSON.parse(readFileSync(bindingPath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  binding = { schema: 1, workspaceId: config.workspaceId, database: 'authority.sqlite', authorityAccepted: false };
  const fd = openSync(bindingPath, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(binding)); } finally { closeSync(fd); }
}
if (binding.schema !== 1 || binding.workspaceId !== config.workspaceId || binding.database !== 'authority.sqlite') {
  throw new Error('host_workspace_binding_mismatch');
}
const secretsPath = join(data, 'host-secrets.json');
let secrets;
try { secrets = JSON.parse(readFileSync(secretsPath, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  secrets = { jwt: randomBytes(48).toString('base64url'), audit: randomBytes(48).toString('base64url'), media: randomBytes(32).toString('hex') };
  const fd = openSync(secretsPath, 'wx', 0o600);
  try { writeFileSync(fd, JSON.stringify(secrets)); } finally { closeSync(fd); }
}
for (const key of ['jwt', 'audit', 'media']) {
  if (typeof secrets[key] !== 'string' || secrets[key].length < 43) throw new Error('host_secrets_invalid');
}
// Set only an allowlisted environment. Never inherit a cloud DB/host setting.
Object.assign(process.env, {
  AUTH_JWT_SECRET: secrets.jwt, CHAT_AUDIT_HMAC_KEY: secrets.audit,
  CHAT_MEDIA_ENCRYPTION_KEY: secrets.media, SQLITE_DATABASE_PATH: join(data, binding.database),
  HOST: '127.0.0.1', PORT: String(config.port), NODE_ENV: 'production',
  CORS_ORIGINS: `http://127.0.0.1:${config.port}`, EMBEDDED_HOST: 'true',
  REQUIRE_PAIRED_DEVICES: 'true', EMBEDDED_AUTHORITY_ACCEPTED: 'false',
  HOST_LAUNCH_PROOF: createHash('sha256').update(config.launchNonce).digest('hex'),
  HOST_WORKSPACE_ID: config.workspaceId, HOST_PRIVATE_LAUNCH_SECRET: config.launchNonce,
});
delete process.env.BOOTSTRAP_ADMIN_EMAIL;
delete process.env.CHAT_DEV_OTP_CONSOLE;
delete process.env.CHAT_DAILY_BACKUP_ENABLED;
// Identity/data conversion must be accepted separately; no silent file sharing,
// import, seeded owner account, permission escalation or overwrite of app data.
const require = createRequire(import.meta.url);
require('../dist/main.js');
