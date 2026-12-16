import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join, parse, resolve, sep } from 'node:path';

export function assertNoSymlinkComponents(path) {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  let current = root;
  for (const component of absolute.slice(root.length).split(sep)) {
    if (!component) continue;
    current = join(current, component);
    try {
      const metadata = lstatSync(current);
      if (metadata.isSymbolicLink()) throw new Error(`Path must not contain symlinks: ${current}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return absolute;
}

function assertTrustedParents(absolute, allowMissing = false) {
  const root = parse(absolute).root;
  const components = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (let index = 0; index < components.length; index += 1) {
    current = join(current, components[index]);
    let metadata;
    try {
      metadata = lstatSync(current, { bigint: true });
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') return;
      throw error;
    }
    if (!metadata.isDirectory()) throw new Error(`Directory path contains a non-directory component: ${current}`);
    const writableByOthers = (metadata.mode & 0o022n) !== 0n;
    const sticky = (metadata.mode & 0o1000n) !== 0n;
    if (index < components.length - 1 && writableByOthers && !sticky) {
      throw new Error(`Parent directory is writable by others without sticky protection: ${current}`);
    }
  }
}

export function assertPrivateDirectory(path) {
  const absolute = assertNoSymlinkComponents(path);
  const metadata = lstatSync(absolute, { bigint: true });
  assertTrustedParents(absolute);
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || realpathSync(absolute) !== absolute ||
      (metadata.mode & 0o077n) !== 0n || (metadata.mode & 0o700n) !== 0o700n ||
      (typeof process.getuid === 'function' && metadata.uid !== BigInt(process.getuid()))) {
    throw new Error('Directory must be a real, user-owned directory with private 0700 permissions');
  }
  return absolute;
}

export function ensurePrivateDirectory(path) {
  const absolute = assertNoSymlinkComponents(path);
  assertTrustedParents(absolute, true);
  try {
    lstatSync(absolute);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(absolute, { recursive: true, mode: 0o700 });
  }
  return assertPrivateDirectory(absolute);
}
