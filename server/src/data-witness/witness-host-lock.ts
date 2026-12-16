import { constants, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fail } from './witness-crypto';

/** INACTIVE Linux adapter using an EXISTING host utility, no daemon/API.
 * FD-only flock mode locks the inherited open-file-description. The parent
 * retains that SAME description until finally/OS process death closes it.
 * Never pass a command after '3': that would mean a filename, not an FD.
 * No stale-file deletion or PID guessing. Live host UID/ACL remains a gate.
 */
export async function hostLocked<T>(root: string, work: () => Promise<T>): Promise<T> {
    if (realpathSync(root) !== root || (lstatSync(root).mode & 0o077)) fail();
    const file = await open(join(root, 'host-exclusive.lock'), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
        const stat = await file.stat();
        if (!stat.isFile() || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) fail();
        await new Promise<void>((ok, bad) => {
            const child = spawn('/usr/bin/flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', file.fd] });
            const timeout = setTimeout(() => { child.kill('SIGKILL'); bad(new Error('data_witness_host_lock_timeout')); }, 5000);
            child.once('error', e => { clearTimeout(timeout); bad(e); });
            child.once('exit', code => { clearTimeout(timeout); code === 0 ? ok() : bad(new Error('data_witness_host_lock_busy')); });
        });
        return await work();
    } finally { await file.close(); }
}
