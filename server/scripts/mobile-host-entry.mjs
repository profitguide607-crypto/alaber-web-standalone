import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, openSync, closeSync, lstatSync, realpathSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

// Private native service integration. No server/domain code is reimplemented.
// The configuration is an app-private, single-launch file, never a public API.
const file = resolve(process.argv[2] ?? '');
const config = JSON.parse(readFileSync(file, 'utf8'));
if (config.schema !== 1 || !/^[a-f0-9]{64}$/.test(config.launchNonce ?? '') ||
    !/^[a-f0-9]{64}$/.test(config.workspaceId ?? '') ||
    !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535 ||
    typeof config.dataDirectory !== 'string') throw new Error('mobile_host_configuration_invalid');
if (typeof createRequire(import.meta.url)('node:sqlite').DatabaseSync !== 'function') {
  throw new Error('mobile_host_sqlite_unavailable');
}
const data = resolve(config.dataDirectory);
mkdirSync(data, { recursive: true, mode: 0o700 });
if (lstatSync(data).isSymbolicLink() || realpathSync(data) !== data ||
    lstatSync(file).isSymbolicLink() || realpathSync(file) !== file ||
    !file.startsWith(data + '/')) throw new Error('mobile_host_directory_invalid');
chmodSync(data, 0o700);
function ownedJson(name, create) {
  const path = join(data, name);
  try {
    if (lstatSync(path).isSymbolicLink()) throw new Error('mobile_host_state_symlink');
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const value = create(); const fd = openSync(path, 'wx', 0o600);
    try { writeFileSync(fd, JSON.stringify(value)); } finally { closeSync(fd); }
    return value;
  }
}
const binding = ownedJson('workspace-binding.json', () => ({
  schema: 1, workspaceId: config.workspaceId, database: 'authority.sqlite', authorityAccepted: false,
}));
if (binding.schema !== 1 || binding.workspaceId !== config.workspaceId ||
    binding.database !== 'authority.sqlite' || binding.authorityAccepted !== false) {
  throw new Error('mobile_host_workspace_binding_mismatch');
}
const secrets = ownedJson('host-secrets.json', () => ({
  jwt: randomBytes(48).toString('base64url'), audit: randomBytes(48).toString('base64url'),
  media: randomBytes(32).toString('hex'), pepper: randomBytes(48).toString('base64url'),
}));
// R90: an existing secrets file predates the OTP pepper; give it one in place, 0600.
if (typeof secrets.pepper !== 'string' || secrets.pepper.length < 43) {
  secrets.pepper = randomBytes(48).toString('base64url');
  writeFileSync(join(data, 'host-secrets.json'), JSON.stringify(secrets), { mode: 0o600 });
}
for (const key of ['jwt', 'audit', 'media', 'pepper']) {
  if (typeof secrets[key] !== 'string' || secrets[key].length < 43) throw new Error('mobile_host_secrets_invalid');
}
if (secrets.pepper === secrets.jwt) throw new Error('mobile_host_secrets_invalid');
for (const key of Object.keys(process.env)) {
  if (/^(AUTH_|CHAT_|SQLITE_|BOOTSTRAP_|NODE_OPTIONS|NODE_PATH|OPENSSL_CONF)/.test(key)) delete process.env[key];
}
Object.assign(process.env, {
  AUTH_JWT_SECRET: secrets.jwt, OTP_PEPPER: secrets.pepper, CHAT_AUDIT_HMAC_KEY: secrets.audit,
  CHAT_MEDIA_ENCRYPTION_KEY: secrets.media, SQLITE_DATABASE_PATH: join(data, binding.database),
  HOST: '127.0.0.1', PORT: String(config.port), NODE_ENV: 'production',
  CORS_ORIGINS: `http://127.0.0.1:${config.port}`, EMBEDDED_HOST: 'true',
  REQUIRE_PAIRED_DEVICES: 'true', EMBEDDED_AUTHORITY_ACCEPTED: 'false', EMBEDDED_MOBILE_HOST: 'true',
  HOST_LAUNCH_PROOF: createHash('sha256').update(config.launchNonce).digest('hex'),
  HOST_WORKSPACE_ID: config.workspaceId, HOST_PRIVATE_LAUNCH_SECRET: config.launchNonce,
});
createRequire(import.meta.url)('../dist/main.js');
