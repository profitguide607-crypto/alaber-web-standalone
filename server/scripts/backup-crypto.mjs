import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  linkSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { assertPrivateDirectory } from './private-directory.mjs';

const MAGIC = Buffer.from('ALABER-DB-V1');
const SALT_LENGTH = 16;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const HEADER_LENGTH = MAGIC.length + SALT_LENGTH + NONCE_LENGTH;
const CHUNK_SIZE = 1024 * 1024;

function sameFile(left, right) {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameSnapshot(left, right) {
  return sameFile(left, right) && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function pathExists(path) {
  try { lstatSync(path); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function assertSecureOutputDirectory(output) {
  assertPrivateDirectory(dirname(resolve(output)));
}

function openVerifiedFile(path) {
  const absolutePath = resolve(path);
  if (realpathSync(absolutePath) !== absolutePath) throw new Error('File path must not use symlink components');
  const pathStat = lstatSync(absolutePath, { bigint: true });
  if (!pathStat.isFile() || pathStat.isSymbolicLink()) throw new Error('Input must be a regular non-symlink file');
  const fd = openSync(absolutePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const openedStat = fstatSync(fd, { bigint: true });
    if (!openedStat.isFile() || !sameFile(pathStat, openedStat)) throw new Error('Input file changed while it was being opened');
    return { path: absolutePath, fd, stat: openedStat };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function assertInputUnchanged(input, bytesRead) {
  const after = fstatSync(input.fd, { bigint: true });
  const pathAfter = lstatSync(input.path, { bigint: true });
  if (!sameSnapshot(input.stat, after) || !sameFile(after, pathAfter) || bytesRead !== input.stat.size) {
    throw new Error('Input file changed while it was being read');
  }
}

function readPassphrase(keyFile) {
  const input = openVerifiedFile(keyFile);
  try {
    if (input.stat.size > 4096n) throw new Error('Encryption key file is unexpectedly large');
    if ((input.stat.mode & 0o077n) !== 0n) throw new Error('Encryption key permissions must not allow group or other access');
    const bytes = readFileSync(input.fd);
    assertInputUnchanged(input, BigInt(bytes.length));
    const passphrase = bytes.toString('utf8').replace(/\r?\n$/, '');
    if (!passphrase) throw new Error('Encryption key file is empty');
    if (/[\r\n]/.test(passphrase)) throw new Error('Encryption key must contain a single line');
    return passphrase;
  } finally {
    closeSync(input.fd);
  }
}

function deriveKey(passphrase, salt) {
  return scryptSync(passphrase, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
}

function writeAll(fd, buffer) {
  let offset = 0;
  while (offset < buffer.length) offset += writeSync(fd, buffer, offset, buffer.length - offset);
}

function outputIdentity(fd) {
  const stat = fstatSync(fd, { bigint: true });
  return { dev: stat.dev, ino: stat.ino };
}

function assertOutputIdentity(path, identity) {
  const current = lstatSync(path, { bigint: true });
  if (!current.isFile() || current.isSymbolicLink() || !sameFile(current, identity)) {
    throw new Error('Output path changed while the backup was being written');
  }
}

function unlinkOwnedOutput(path, identity) {
  if (!identity) return;
  try {
    const current = lstatSync(path, { bigint: true });
    if (current.isFile() && !current.isSymbolicLink() && sameFile(current, identity)) unlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function encryptBackup(inputPath, outputPath, keyFile) {
  const input = openVerifiedFile(inputPath);
  let outputFd;
  let identity;
  try {
    const output = resolve(outputPath);
    if (input.path === output || pathExists(output)) throw new Error('Encrypted backup output must be a new, separate file');
    assertSecureOutputDirectory(output);
    const salt = randomBytes(SALT_LENGTH);
    const nonce = randomBytes(NONCE_LENGTH);
    const header = Buffer.concat([MAGIC, salt, nonce]);
    const cipher = createCipheriv('aes-256-gcm', deriveKey(readPassphrase(keyFile), salt), nonce);
    cipher.setAAD(header);
    outputFd = openSync(output, 'wx', 0o600);
    identity = outputIdentity(outputFd);
    writeAll(outputFd, header);
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let bytesRead = 0n;
    while (true) {
      const count = readSync(input.fd, buffer, 0, buffer.length, null);
      if (count === 0) break;
      bytesRead += BigInt(count);
      writeAll(outputFd, cipher.update(buffer.subarray(0, count)));
    }
    assertInputUnchanged(input, bytesRead);
    writeAll(outputFd, cipher.final());
    writeAll(outputFd, cipher.getAuthTag());
    fsyncSync(outputFd);
    assertOutputIdentity(output, identity);
    closeSync(outputFd);
    outputFd = undefined;
  } catch (error) {
    if (outputFd !== undefined) closeSync(outputFd);
    unlinkOwnedOutput(resolve(outputPath), identity);
    throw error;
  } finally {
    closeSync(input.fd);
  }
}

function readHeader(fd) {
  const header = Buffer.alloc(HEADER_LENGTH);
  const bytesRead = readSync(fd, header, 0, HEADER_LENGTH, null);
  if (bytesRead !== HEADER_LENGTH || !header.subarray(0, MAGIC.length).equals(MAGIC)) return undefined;
  return header;
}

async function decryptAuthenticated(input, outputPath, keyFile, header) {
  const output = resolve(outputPath);
  if (input.path === output || pathExists(output)) throw new Error('Decrypted backup output must be a new, separate file');
  assertSecureOutputDirectory(output);
  const size = Number(input.stat.size);
  if (!Number.isSafeInteger(size) || size < HEADER_LENGTH + TAG_LENGTH) throw new Error('Encrypted backup is truncated or too large');
  const salt = header.subarray(MAGIC.length, MAGIC.length + SALT_LENGTH);
  const nonce = header.subarray(MAGIC.length + SALT_LENGTH);
  const tag = Buffer.alloc(TAG_LENGTH);
  const tagBytes = readSync(input.fd, tag, 0, TAG_LENGTH, size - TAG_LENGTH);
  if (tagBytes !== TAG_LENGTH) throw new Error('Encrypted backup authentication tag is missing');
  const decipher = createDecipheriv('aes-256-gcm', deriveKey(readPassphrase(keyFile), salt), nonce);
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  let outputFd;
  let identity;
  try {
    outputFd = openSync(output, 'wx', 0o600);
    identity = outputIdentity(outputFd);
    const ciphertextLength = size - HEADER_LENGTH - TAG_LENGTH;
    let remaining = ciphertextLength;
    let bytesRead = BigInt(HEADER_LENGTH);
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    while (remaining > 0) {
      const count = readSync(input.fd, buffer, 0, Math.min(buffer.length, remaining), null);
      if (count === 0) throw new Error('Encrypted backup ciphertext ended unexpectedly');
      remaining -= count;
      bytesRead += BigInt(count);
      writeAll(outputFd, decipher.update(buffer.subarray(0, count)));
    }
    assertInputUnchanged(input, BigInt(size));
    writeAll(outputFd, decipher.final());
    fsyncSync(outputFd);
    assertOutputIdentity(output, identity);
    closeSync(outputFd);
    outputFd = undefined;
    return { legacyFormat: false };
  } catch (error) {
    if (outputFd !== undefined) closeSync(outputFd);
    unlinkOwnedOutput(output, identity);
    throw error;
  }
}

function copyInputToPrivateFile(input, destination) {
  let outputFd;
  try {
    outputFd = openSync(destination, 'wx', 0o600);
    const buffer = Buffer.allocUnsafe(CHUNK_SIZE);
    let position = 0;
    let total = 0n;
    while (true) {
      const count = readSync(input.fd, buffer, 0, buffer.length, position);
      if (count === 0) break;
      position += count;
      total += BigInt(count);
      writeAll(outputFd, buffer.subarray(0, count));
    }
    assertInputUnchanged(input, total);
    fsyncSync(outputFd);
    closeSync(outputFd);
    outputFd = undefined;
  } finally {
    if (outputFd !== undefined) closeSync(outputFd);
  }
}

async function decryptLegacy(input, outputPath, keyFile) {
  const output = resolve(outputPath);
  if (input.path === output || pathExists(output)) throw new Error('Decrypted backup output must be a new, separate file');
  assertSecureOutputDirectory(output);
  const temporaryDirectory = mkdtempSync(join(dirname(output), '.alaber-legacy-'));
  chmodSync(temporaryDirectory, 0o700);
  const encryptedCopy = join(temporaryDirectory, 'legacy.sqlite.enc');
  const decryptedCopy = join(temporaryDirectory, 'legacy.sqlite');
  try {
    copyInputToPrivateFile(input, encryptedCopy);
    const passphrase = readPassphrase(keyFile);
    const result = spawnSync('openssl', [
      'enc', '-d', '-aes-256-cbc', '-pbkdf2', '-in', encryptedCopy,
      '-out', decryptedCopy, '-pass', 'stdin',
    ], { input: Buffer.from(`${passphrase}\n`), stdio: ['pipe', 'ignore', 'ignore'], timeout: 600_000 });
    if (result.error || result.status !== 0) throw new Error('Could not decrypt the legacy backup; check the key and artifact');
    chmodSync(decryptedCopy, 0o600);
    const fd = openSync(decryptedCopy, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    linkSync(decryptedCopy, output);
    return { legacyFormat: true };
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function decryptBackup(inputPath, outputPath, keyFile, { allowLegacy = false } = {}) {
  const input = openVerifiedFile(inputPath);
  try {
    const output = resolve(outputPath);
    if (input.path === output || pathExists(output)) throw new Error('Decrypted backup output must be a new, separate file');
    const header = readHeader(input.fd);
    if (header) return await decryptAuthenticated(input, output, keyFile, header);
    if (!allowLegacy) throw new Error('Legacy AES-CBC backups are unauthenticated; verify provenance and pass --allow-legacy-cbc explicitly');
    return await decryptLegacy(input, output, keyFile);
  } finally {
    closeSync(input.fd);
  }
}
