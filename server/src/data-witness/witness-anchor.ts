import { digest, exact, fail, hex } from './witness-crypto';
/** INACTIVE pluggable anchor contract, requiring full-head compare-and-swap.
 * Latest owner boundary: use EXISTING host; full host+anchor rollback is a
 * separate UNRESOLVED threat (P0 mitigated, NOT closed). Interface naming is
 * historical, not an attestation. Same-host adapter never claims hardware.
 */
export interface AnchorCheckpoint {
    anchor: string;
    generation: number;
    checkpoint: string;
}
export interface NonRollbackWitnessAnchor {
    readFresh(): Promise<AnchorCheckpoint>;
    compareAndAdvance(expected: AnchorCheckpoint, checkpoint: string): Promise<AnchorCheckpoint>;
}
/** Runtime callers MUST inject an explicit, owner-pinned backend.
 * Merely implementing this interface is not proof of non-rollbackability.
 * No production provider, new service, root enrollment or TPM provisioning is
 * installed or implied by this source. All adapter evidence remains a gate.
 */
export class RequiredWitnessAnchor {
    constructor(private readonly provider: NonRollbackWitnessAnchor, readonly pinnedIdentity: string) {
        if (!provider || !hex(pinnedIdentity) ||
            typeof provider.readFresh !== 'function' ||
            typeof provider.compareAndAdvance !== 'function')
            fail();
    }
    private validate(value: AnchorCheckpoint): AnchorCheckpoint {
        exact(value, ['anchor', 'generation', 'checkpoint']);
        if (value.anchor !== this.pinnedIdentity || !Number.isSafeInteger(value.generation) ||
            value.generation < 0 || !hex(value.checkpoint))
            fail();
        return Object.freeze({ ...value });
    }
    async read(): Promise<AnchorCheckpoint> {
        return this.validate(await this.provider.readFresh());
    }
    async advance(expected: AnchorCheckpoint, checkpoint: string): Promise<AnchorCheckpoint> {
        this.validate(expected);
        if (!hex(checkpoint) || checkpoint === expected.checkpoint ||
            expected.generation >= Number.MAX_SAFE_INTEGER)
            fail();
        const updated = this.validate(await this.provider.compareAndAdvance(expected, checkpoint));
        if (updated.generation !== expected.generation + 1 || updated.checkpoint !== checkpoint)
            fail();
        return updated;
    }
    matches(value: AnchorCheckpoint, state: unknown, generation: number): boolean {
        this.validate(value);
        return value.generation === generation && value.checkpoint === digest(state);
    }
}
