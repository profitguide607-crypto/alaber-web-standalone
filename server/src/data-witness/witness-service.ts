import { createPublicKey, type KeyObject } from 'node:crypto';
import { bounded, digest, exact, fail, hex, verified, ZERO } from './witness-crypto';
import { WitnessJournal } from './witness-journal';
// INACTIVE candidate, direct API only; no HTTP handler, account DB or app imports.
// One explicitly enrolled device/scope per independent journal in this round.
export class WitnessService {
    private readonly device: string;
    constructor(private readonly journal: WitnessJournal, private readonly clientPublicKey: KeyObject, private readonly now = () => Date.now()) {
        if (clientPublicKey.type !== 'public' || clientPublicKey.asymmetricKeyType !== 'ed25519')
            fail();
        const jwk = createPublicKey(clientPublicKey.export({ format: 'pem', type: 'spki' })).export({ format: 'jwk' });
        if (digest(jwk) === journal.crypto.keyId)
            fail();
        this.device = jwk.x!;
    }
    async execute(frame: unknown) {
        bounded(frame, 8192);
        const f = verified(frame, this.clientPublicKey);
        exact(f, ['protocol', 'scope', 'device', 'nonce', 'issued_at', 'body']);
        if (!['data-witness-read-v1', 'data-witness-commit-v1', 'data-witness-status-v1'].includes(f.protocol) || !hex(f.scope) || f.device !== this.device || !hex(f.nonce) || !Number.isSafeInteger(f.issued_at) || f.issued_at > this.now() + 5000 || f.issued_at < this.now() - 30000)
            fail();
        return this.journal.transaction(state => {
            if (state.scope !== f.scope || state.device !== f.device)
                fail();
            const response = (body: Record<string, any>) => this.journal.crypto.receipt({ protocol: 'data-witness-response-v1', request: f.nonce, scope: state.scope, device: state.device, epoch: state.epoch, sequence: state.sequence, head: state.head, expires_at: this.now() + 30000, ...body });
            if (f.protocol === 'data-witness-read-v1') {
                exact(f.body, []);
                return { changed: false, value: response({ status: 'head' }) };
            }
            if (f.protocol === 'data-witness-status-v1') {
                exact(f.body, ['operation', 'command']);
                if (!hex(f.body.operation) || !hex(f.body.command))
                    fail();
                const entry = state.entries.find(r => r.body.operation === f.body.operation);
                if (entry && entry.body.command !== f.body.command)
                    fail();
                return { changed: false, value: response({ status: entry ? 'committed' : 'not_found', operation: f.body.operation, command: f.body.command, commit: entry?.receipt ?? null }) };
            }
            const c = f.body;
            exact(c, ['operation', 'expected_sequence', 'expected_head', 'next_head', 'base']);
            if (!hex(c.operation) || !hex(c.expected_head) || !hex(c.next_head) || c.next_head === ZERO || c.next_head === c.expected_head || !Number.isSafeInteger(c.expected_sequence) || c.expected_sequence < 0)
                fail();
            const base = verified(c.base, this.journal.crypto.publicKey);
            exact(base, ['protocol', 'request', 'scope', 'device', 'epoch', 'sequence', 'head', 'expires_at', 'status', 'key_id']);
            if (base.protocol !== 'data-witness-response-v1' || base.status !== 'head' || base.key_id !== this.journal.crypto.keyId || base.scope !== state.scope || base.device !== state.device || base.epoch !== state.epoch || !Number.isSafeInteger(base.expires_at) || base.expires_at < this.now() || base.expires_at > this.now() + 35000 || base.sequence !== c.expected_sequence || base.head !== c.expected_head)
                fail();
            if (state.entries.some(r => r.body.operation === c.operation) || state.sequence !== c.expected_sequence || state.head !== c.expected_head)
                fail();
            const command = digest({ scope: state.scope, device: state.device, operation: c.operation, expected_sequence: c.expected_sequence, expected_head: c.expected_head, next_head: c.next_head });
            const body = { protocol: 'data-witness-commit-receipt-v1', scope: state.scope, device: state.device, epoch: state.epoch, sequence: state.sequence + 1, previous: state.head, head: c.next_head, operation: c.operation, command };
            const receipt = this.journal.crypto.receipt(body), audit = this.journal.crypto.mac(body);
            if (!this.journal.crypto.auditValid(body, audit))
                fail();
            state.entries.push({ body, receipt, audit });
            state.sequence++;
            state.head = c.next_head;
            return { changed: true, value: response({ status: 'committed', operation: c.operation, command, commit: receipt }) };
        });
    }
}
