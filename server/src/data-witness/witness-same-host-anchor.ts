import { constants, lstatSync, realpathSync } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { type AnchorCheckpoint, type NonRollbackWitnessAnchor } from './witness-anchor';
import { canonical, digest, exact, fail, hex, nonce, ZERO } from './witness-crypto';
import { hostLocked } from './witness-host-lock';

/** INACTIVE same-existing-host FILE adapter. CAS binds expected full head.
 * NOT hardware / NOT resistant to restoring this host plus its anchor.
 * Requires explicit pinned identity and a separately approved existing root.
 * No server, HTTP route, environment default, new provider or DB is created.
 */
export class SameHostWitnessAnchor implements NonRollbackWitnessAnchor {
    constructor(readonly root: string, readonly identity: string, forbiddenRoots: string[]) {
        if (!hex(identity) || !isAbsolute(root) || realpathSync(root) !== root || forbiddenRoots.length < 2) fail();
        const s = lstatSync(root);
        if (!s.isDirectory() || (s.mode & 0o077) || (process.getuid && s.uid !== process.getuid())) fail();
        for (const f of forbiddenRoots.map(x => realpathSync(x)))
            if (root === f || root.startsWith(f + '/') || f.startsWith(root + '/')) fail();
    }
    private validate(v: any): AnchorCheckpoint {
        exact(v, ['anchor', 'generation', 'checkpoint']);
        if (v.anchor !== this.identity || !Number.isSafeInteger(v.generation) || v.generation < 0 || !hex(v.checkpoint)) fail();
        return v;
    }
    private async load() {
        const f = await open(join(this.root, 'head.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
            const stat = await f.stat();
            if (!stat.isFile() || stat.size > 512 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) fail();
            return this.validate(JSON.parse(await f.readFile('utf8')));
        } finally { await f.close(); }
    }
    private async publish(value: AnchorCheckpoint, initial: boolean) {
        const target = join(this.root, 'head.json'), temp = join(this.root, 'candidate-' + nonce());
        const f = await open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
            await f.writeFile(canonical(value)); await f.sync(); await f.close();
            if (initial) {
                // Must remain explicit single enrollment; never repair missing state.
                try { lstatSync(target); return fail(); } catch(e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
            }
            await rename(temp, target);
            const dir = await open(this.root, constants.O_RDONLY); try { await dir.sync(); } finally { await dir.close(); }
        } finally { await f.close().catch(() => {}); await unlink(temp).catch(() => {}); }
    }
    async enroll(ownerApproved: boolean) {
        if (!ownerApproved) fail();
        return hostLocked(this.root, async () => {
            try { lstatSync(join(this.root, 'head.json')); return fail(); } catch(e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
            await this.publish({anchor: this.identity, generation: 0, checkpoint: ZERO}, true);
        });
    }
    async readFresh() { return hostLocked(this.root, () => this.load()); }
    async compareAndAdvance(expected: AnchorCheckpoint, checkpoint: string) {
        this.validate(expected);
        if (!hex(checkpoint) || checkpoint === expected.checkpoint || expected.generation >= Number.MAX_SAFE_INTEGER) fail();
        return hostLocked(this.root, async () => {
            const previous = await this.load();
            if (digest(previous) !== digest(expected)) fail();
            const next = {anchor: this.identity, generation: previous.generation + 1, checkpoint};
            await this.publish(next, false); return next;
        });
    }
}
