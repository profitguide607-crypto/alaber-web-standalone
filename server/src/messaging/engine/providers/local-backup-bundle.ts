import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { backup, DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, chmod, copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { c as pack, x as unpack } from 'tar';
const MAGIC = Buffer.from('ALABER-BACKUP-V2\0');
type ObjectRecord = { key: string; file: string; bytes: number; sha256: string };
type Manifest = { version: 2; database: { bytes: number; sha256: string }; objects: ObjectRecord[] };
@Injectable()
export class LocalBackupBundle {
 root() { return resolve(process.env.CHAT_LOCAL_BACKUP_DIR ?? './data/chat-backups'); }
 private key() {
  const secret = process.env.CHAT_LOCAL_SECRET ?? process.env.CHAT_AUDIT_HMAC_KEY;
  if (!secret || secret.length < 32) throw new ServiceUnavailableException('Local backup secret required');
  return createHash('sha256').update(secret).digest();
 }
 private async digest(path: string) {
  const hash = createHash('sha256'); let bytes = 0;
  for await (const chunk of createReadStream(path)) { hash.update(chunk); bytes += chunk.length; }
  return { bytes, sha256: hash.digest('hex') };
 }
 private objectPath(key: string) {
  if (!/^[a-zA-Z0-9/_-]{1,240}$/.test(key) || key.split('/').some(s => !s || s === '.' || s === '..')) throw new BadRequestException('Invalid media key');
  const root = resolve(process.env.CHAT_LOCAL_STORAGE_DIR ?? './data/chat-media');
  return resolve(root, key);
 }
 async create(database: DatabaseSync) {
  this.key(); await mkdir(this.root(), { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(this.root(), '.snapshot-'));
  const id = new Date().toISOString().replace(/[^0-9]/g, '') + '-' + randomBytes(5).toString('hex');
  const partial = join(this.root(), id + '.partial');
  try {
   const sqlite = join(stage, 'database.sqlite'); await backup(database, sqlite); await chmod(sqlite, 0o600);
   const snapshot = new DatabaseSync(sqlite, { readOnly: true });
   let rows: { object_key: string; size: number; sha256: string }[];
   try {
    rows = snapshot.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chat_uploads'").get() ? snapshot.prepare("SELECT DISTINCT object_key,size,sha256 FROM chat_uploads WHERE state='verified' ORDER BY object_key").all() as typeof rows : [];
   } finally { snapshot.close(); }
   const manifest: Manifest = { version: 2, database: await this.digest(sqlite), objects: [] };
   await mkdir(join(stage, 'objects'), { mode: 0o700 });
   for (const row of rows) {
    const source = this.objectPath(row.object_key); const info = await lstat(source);
    if (!info.isFile() || info.isSymbolicLink()) throw new BadRequestException('Invalid media object');
    const file = `objects/${manifest.objects.length}`;
    await copyFile(source, join(stage, file)); await chmod(join(stage, file), 0o600);
    const hash = await this.digest(join(stage, file));
    if (hash.bytes !== row.size || hash.sha256 !== row.sha256) throw new BadRequestException('Missing or corrupt media; backup not published');
    manifest.objects.push({ key: row.object_key, file, ...hash });
   }
   await writeFile(join(stage, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
   const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', this.key(), iv);
   await writeFile(partial, Buffer.concat([MAGIC, iv]), { flag: 'wx', mode: 0o600 });
   await pipeline(pack({ cwd: stage, gzip: true, portable: true }, ['manifest.json', 'database.sqlite', 'objects']), cipher, createWriteStream(partial, { flags: 'a' }));
   await appendFile(partial, cipher.getAuthTag());
   const final = join(this.root(), id + '.enc'); await rename(partial, final);
   return { id, sha256: (await this.digest(final)).sha256 };
  } finally { await rm(stage, { recursive: true, force: true }); await rm(partial, { force: true }); }
 }
 async verifyBundle(id: string, destination?: string): Promise<Buffer> {
  if (!/^[0-9]+-[a-f0-9]{10}$/.test(id)) throw new BadRequestException('Invalid backup ID');
  const file = join(this.root(), id + '.enc'), size = (await lstat(file)).size;
  const header = Buffer.alloc(MAGIC.length + 12), tag = Buffer.alloc(16);
  const handle = await import('node:fs/promises').then(fs => fs.open(file, 'r'));
  try { await handle.read(header, 0, header.length, 0); await handle.read(tag, 0, 16, size - 16); } finally { await handle.close(); }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC) || size <= header.length + 16) throw new BadRequestException('Invalid backup header');
  const stage = await mkdtemp(join(this.root(), '.verify-'));
  try {
   const archive = join(stage, 'verified.tar.gz'), decipher = createDecipheriv('aes-256-gcm', this.key(), header.subarray(MAGIC.length));
   decipher.setAuthTag(tag);
   // Authenticate the complete ciphertext before any archive extraction.
   await pipeline(createReadStream(file, { start: header.length, end: size - 17 }), decipher, createWriteStream(archive, { mode: 0o600 }));
   const extract = join(stage, 'extract'); await mkdir(extract, { mode: 0o700 });
   const seen = new Set<string>(); let invalid = false;
   await unpack({ file: archive, cwd: extract, strict: true, preserveOwner: false,
    filter: (path, entry) => {
     if (!('type' in entry)) { invalid = true; return false; }
     const directory = path === 'objects/' && entry.type === 'Directory';
     const allowed = directory || ((path === 'manifest.json' || path === 'database.sqlite' || /^objects\/[0-9]+$/.test(path)) && entry.type === 'File');
     if (!allowed || seen.has(path)) { invalid = true; return false; }
     seen.add(path); return true;
    } });
   if (invalid) throw new BadRequestException('Invalid backup entries');
   const manifest = JSON.parse(await readFile(join(extract, 'manifest.json'), 'utf8')) as Manifest;
   if (manifest.version !== 2 || !Array.isArray(manifest.objects)) throw new BadRequestException('Invalid backup manifest');
   const sqlite = join(extract, 'database.sqlite'), hash = await this.digest(sqlite);
   if (hash.bytes !== manifest.database.bytes || hash.sha256 !== manifest.database.sha256) throw new BadRequestException('Invalid SQLite checksum');
   const database = new DatabaseSync(sqlite, { readOnly: true });
   try { if (database.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok') throw new BadRequestException('SQLite integrity failed'); } finally { database.close(); }
   const keys = new Set<string>();
   for (const [index, row] of manifest.objects.entries()) {
    this.objectPath(row.key);
    if (row.file !== `objects/${index}` || keys.has(row.key)) throw new BadRequestException('Invalid media manifest');
    keys.add(row.key); const info = await this.digest(join(extract, row.file));
    if (info.bytes !== row.bytes || info.sha256 !== row.sha256) throw new BadRequestException('Invalid media checksum');
   }
   if (destination) {
    // Never replace a running workspace. Only an absent offline staging directory is accepted.
    const target = resolve(destination); await mkdir(target, { mode: 0o700 });
    try {
     await copyFile(sqlite, join(target, 'database.sqlite'));
     for (const row of manifest.objects) {
      const out = join(target, 'chat-media', row.key); await mkdir(resolve(out, '..'), { recursive: true, mode: 0o700 });
      await copyFile(join(extract, row.file), out); await chmod(out, 0o600);
     }
     await writeFile(join(target, 'MANIFEST.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 });
    } catch (error) { await rm(target, { recursive: true, force: true }); throw error; }
   }
   return readFile(sqlite);
  } finally { await rm(stage, { recursive: true, force: true }); }
 }
}
