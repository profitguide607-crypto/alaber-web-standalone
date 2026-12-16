import { constants, lstatSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { createPrivateKey, createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { canonical, exact, fail, hex, WitnessCrypto } from './witness-crypto';
const roles = ['witness-signing', 'witness-audit', 'witness-journal'] as const;
const fingerprint = (v: Buffer) => createHash('sha256').update(v).digest('hex');
function rootCheck(root: string, forbiddenStores: string[]) {
    if (realpathSync(root) !== root || forbiddenStores.length < 2) fail();
    for (const f of forbiddenStores.map(p => realpathSync(p)))
        if (f === root || f.startsWith(root + '/') || root.startsWith(f + '/')) fail();
    const s = lstatSync(root);
    if (!s.isDirectory() || (s.mode & 0o077) || (process.getuid && s.uid !== process.getuid())) fail();
}
/** INACTIVE exact-purpose enrollment + read path; never reads session/chat/DB
 * env vars. No default root, fallback, replace/rotate/recover or key export.
 * Enrollment pins are returned OUT OF BAND and must not be trusted from disk.
 * ACL of actual service process and pin channel remain live acceptance gates.
 */
export async function enrollWitnessKeys(root: string, approved: boolean, forbiddenPins: string[], forbiddenStores: string[]) {
    rootCheck(root, forbiddenStores);
    if (!approved || forbiddenPins.length < 2 || !forbiddenPins.every(hex)) fail();
    const signing = generateKeyPairSync('ed25519').privateKey.export({format:'jwk'});
    const values = [Buffer.from(signing.d!, 'base64url'), randomBytes(32), randomBytes(32)];
    const pins = Object.fromEntries(roles.map((r, i) => [r, fingerprint(values[i])]));
    if (new Set(Object.values(pins)).size !== 3 || Object.values(pins).some(p => forbiddenPins.includes(p))) fail();
    const file = await open(join(root, 'witness-keys-v1.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
        await file.writeFile(canonical({format:'data-witness-runtime-keys-v1', signing, roles:Object.fromEntries(roles.map((r,i)=>[r,values[i].toString('base64url')]))}));
        await file.sync();
    } finally { await file.close(); values.forEach(v => v.fill(0)); }
    return Object.freeze(pins);
}
export async function loadWitnessKeys(root: string, pins: Record<string, string>, forbiddenPins: string[], forbiddenRoots: Buffer[], forbiddenStores: string[]) {
    rootCheck(root, forbiddenStores);
    exact(pins, [...roles]);
    if (forbiddenPins.length < 2 || !forbiddenPins.every(hex)) fail();
    const f = await open(join(root, 'witness-keys-v1.json'), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
        const stat = await f.stat();
        if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 2048 || (process.getuid && stat.uid !== process.getuid())) fail();
        const v = JSON.parse(await f.readFile('utf8'));
        exact(v, ['format','signing','roles']); exact(v.roles, [...roles]);
        if (v.format !== 'data-witness-runtime-keys-v1') fail();
        const keys = roles.map(role => {
            if (typeof v.roles[role] !== 'string') return fail();
            const value = Buffer.from(v.roles[role], 'base64url'), fp = fingerprint(value);
            if (value.length !== 32 || value.toString('base64url') !== v.roles[role] || fp !== pins[role] || forbiddenPins.includes(fp)) fail();
            return value;
        });
        try {
            if (v.signing.d !== keys[0].toString('base64url')) fail();
            return new WitnessCrypto(createPrivateKey({format:'jwk',key:v.signing}), keys[1], keys[2], forbiddenRoots);
        } finally { keys.forEach(k => k.fill(0)); }
    } finally { await f.close(); }
}
