import { constants, realpathSync, lstatSync } from 'node:fs';
import { open, readFile, rename, unlink } from 'node:fs/promises';
import { isAbsolute, resolve, join } from 'node:path';
import { RequiredWitnessAnchor, type AnchorCheckpoint } from './witness-anchor';
import { fail, digest, hex, nonce, WitnessCrypto, canonical, ZERO, verified } from './witness-crypto';
export interface WitnessState {
    anchor: string;
    generation: number;
    epoch: string;
    scope: string;
    device: string;
    sequence: number;
    head: string;
    entries: Array<Record<string, any>>;
}
// Independent encrypted FILE journal, not SQLite and not an app schema migration.
// Root must already exist privately and must not overlap any forbidden store.
export class WitnessJournal {
    private readonly file: string;
    private readonly lock: string;
    private readonly candidate: string;
    constructor(readonly root: string, readonly crypto: WitnessCrypto, forbiddenRoots: string[], private readonly anchor: RequiredWitnessAnchor, private readonly processLock?: <T>(work: () => Promise<T>) => Promise<T>) {
        if (!(anchor instanceof RequiredWitnessAnchor))
            fail();
        if (!isAbsolute(root) || resolve(root) !== root || realpathSync(root) !== root || forbiddenRoots.length < 2)
            fail();
        const stat = lstatSync(root);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()))
            fail();
        for (const value of forbiddenRoots) {
            if (!isAbsolute(value))
                fail();
            const f = realpathSync(value);
            if (root === f || root.startsWith(f + '/') || f.startsWith(root + '/'))
                fail();
        }
        this.file = join(root, 'data-witness-v1.enc');
        this.lock = join(root, 'data-witness-v1.lock');
        this.candidate = join(root, 'data-witness-candidate-v2.enc');
    }
    private async acquire() {
        try {
            const file = await open(this.lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
            // Never mix lock protocols on the same root. Kernel-lock marker is
            // permanent. Legacy callers refuse a root already using that mode.
            try {
                lstatSync(join(this.root, 'host-exclusive.lock'));
            } catch (e) {
                if ((e as NodeJS.ErrnoException).code === 'ENOENT') return file;
                await file.close(); await unlink(this.lock); throw e;
            }
            await file.close(); await unlink(this.lock); return fail();
        }
        catch {
            return fail();
        }
    }
    private validate(state: any): WitnessState {
        if (!state || state.anchor !== this.anchor.pinnedIdentity || !Number.isSafeInteger(state.generation) || state.generation !== state.sequence + 1 || Object.keys(state).sort().join('|') !== 'anchor|device|entries|epoch|generation|head|scope|sequence' || !hex(state.epoch) || !hex(state.scope) || !Array.isArray(state.entries) || !Number.isSafeInteger(state.sequence) || state.sequence < 0 || state.entries.length !== state.sequence || !hex(state.head) || typeof state.device !== 'string')
            fail();
        let previous = ZERO;
        const operations = new Set<string>();
        for (let i = 0; i < state.entries.length; i++) {
            const row = state.entries[i];
            if (!row || Object.keys(row).sort().join('|') !== 'audit|body|receipt' || !this.crypto.auditValid(row.body, row.audit))
                fail();
            const body = row.body;
            verified(row.receipt, this.crypto.publicKey);
            if (body.sequence !== i + 1 || body.previous !== previous || body.epoch !== state.epoch || body.scope !== state.scope || body.device !== state.device || !hex(body.head) || !hex(body.operation) || !hex(body.command) || operations.has(body.operation) || digest({ ...body, key_id: this.crypto.keyId }) !== digest(Object.fromEntries(Object.entries(row.receipt).filter(([k]) => k !== 'signature'))))
                fail();
            operations.add(body.operation);
            previous = body.head;
        }
        if (state.head !== previous)
            fail();
        return state;
    }
    private async readEncrypted(path: string): Promise<any | undefined> {
        let file;
        try {
            file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
            const stat = await file.stat();
            if (!stat.isFile() || stat.size > 12000000 || stat.size < 32 || (stat.mode & 0o077) !== 0)
                fail();
            return this.crypto.open(JSON.parse(await file.readFile('utf8')));
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT')
                return undefined;
            return fail();
        }
        finally {
            await file?.close();
        }
    }
    private async syncDirectory() {
        const directory = await open(this.root, constants.O_RDONLY);
        try {
            await directory.sync();
        }
        finally {
            await directory.close();
        }
    }
    private async writeEncrypted(path: string, body: unknown) {
        const text = canonical(this.crypto.seal(body));
        if (Buffer.byteLength(text) > 12000000)
            fail();
        const temporary = join(this.root, 'pending-' + nonce() + '.enc');
        let renamed = false;
        const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try {
            await file.writeFile(text);
            await file.sync();
            await file.close();
            await rename(temporary, path);
            renamed = true;
            await this.syncDirectory();
        }
        finally {
            await file.close().catch(() => { });
            if (!renamed)
                await unlink(temporary).catch(() => { });
        }
    }
    private async discardCandidate() {
        await unlink(this.candidate);
        await this.syncDirectory();
    }
    private async load(): Promise<{
        state: WitnessState;
        fresh: AnchorCheckpoint;
    }> {
        const fresh = await this.anchor.read();
        const candidate = await this.readEncrypted(this.candidate);
        const current = await this.readEncrypted(this.file);
        if (current !== undefined)
            this.validate(current);
        if (candidate !== undefined) {
            if (Object.keys(candidate).sort().join('|') !== 'format|next|previous' || candidate.format !== 'data-witness-candidate-v2')
                fail();
            const next = this.validate(candidate.next), previous = candidate.previous;
            if (!previous || previous.anchor !== this.anchor.pinnedIdentity || next.generation !== previous.generation + 1 || !hex(previous.checkpoint))
                fail();
            if (this.anchor.matches(fresh, next, next.generation)) {
                // Anchor advanced but acknowledgement or final file was lost.
                // Complete EXACT stored candidate only, never repeat approval.
                await this.writeEncrypted(this.file, next);
                await this.discardCandidate();
                return { state: next, fresh };
            }
            if (fresh.generation === previous.generation && fresh.checkpoint === previous.checkpoint &&
                current !== undefined && this.anchor.matches(fresh, current, current.generation)) {
                // Candidate never reached trusted anchor. Discard only the
                // uncommitted journal candidate; old committed data is kept.
                await this.discardCandidate();
                return { state: current, fresh };
            }
            return fail();
        }
        if (current === undefined || !this.anchor.matches(fresh, current, current.generation))
            fail();
        return { state: current, fresh };
    }
    private async publish(previous: AnchorCheckpoint, next: WitnessState) {
        this.validate(next);
        if (next.generation !== previous.generation + 1)
            fail();
        try {
            lstatSync(this.candidate);
            return fail();
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                throw error;
        }
        // Audit and complete next state have already been validated. Any failure
        // before the anchor advance leaves the trusted checkpoint unchanged.
        await this.writeEncrypted(this.candidate, { format: 'data-witness-candidate-v2', previous, next });
        await this.anchor.advance(previous, digest(next));
        // Never decrement trusted state after this point. Uncertain completion
        // is resolved from exact candidate + anchor on next authenticated load.
        await this.writeEncrypted(this.file, next);
        await this.discardCandidate();
    }
    private async provisionUnlocked(scope: string, device: string, ownerApproved: boolean) {
        if (!ownerApproved || !hex(scope) || !/^[A-Za-z0-9_-]{43}$/.test(device))
            fail();
        if (this.processLock) {
            try { lstatSync(this.lock); return fail(); }
            catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
        }
        const lock = this.processLock ? undefined : await this.acquire();
        try {
            try {
                lstatSync(this.file);
                return fail();
            }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
                    throw error;
            }
            const fresh = await this.anchor.read();
            if (fresh.generation !== 0 || fresh.checkpoint !== ZERO || await this.readEncrypted(this.candidate) !== undefined)
                fail();
            await this.publish(fresh, { anchor: this.anchor.pinnedIdentity, generation: 1, scope, device, epoch: nonce(), sequence: 0, head: ZERO, entries: [] });
        }
        finally {
            if (lock) { await lock.close(); await unlink(this.lock); }
        }
    }
    private async transactionUnlocked<T>(work: (state: WitnessState) => {
        value: T;
        changed: boolean;
    }) {
        if (this.processLock) {
            try { lstatSync(this.lock); return fail(); }
            catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
        }
        const lock = this.processLock ? undefined : await this.acquire();
        try {
            const { state, fresh } = await this.load();
            const result = work(state);
            if (result instanceof Promise)
                fail();
            if (result.changed)
                await this.publish(fresh, { ...state, generation: fresh.generation + 1 });
            return result.value;
        }
        finally {
            if (lock) { await lock.close(); await unlink(this.lock); }
        }
    }
    async provision(scope: string, device: string, ownerApproved: boolean) {
        const work = () => this.provisionUnlocked(scope, device, ownerApproved);
        return this.processLock ? this.processLock(work) : work();
    }
    async transaction<T>(work: (state: WitnessState) => {value: T; changed: boolean}) {
        const run = () => this.transactionUnlocked(work);
        return this.processLock ? this.processLock(run) : run();
    }

}
