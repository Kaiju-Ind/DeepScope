/**
 * A per-host cache of the fair pick state, so a claim does not read and decode every backlogged leaf and every node
 * above them each time.
 *
 * A claim needs two reads before it can pick: the backlog hint rows of the leaves this host may run, and the
 * `partitions` rows above them. With 1,000 backlogged tenants that is about 3,000 rows, and decoding them cost more
 * than the rest of the claim. The cache keeps that state in memory between claims of one store view and updates it
 * as the host claims, exactly as one batch already did:
 *
 * ```text
 *  claim 1 (cold)    read hints + passes in the claim transaction ──► pick ──► commit ──► put(state)
 *  claim 2..n        take(state) ──────────────────────────────────► pick ──► commit ──► put(state)
 *  state older       take() returns nothing: read again in the       pick ──► commit ──► put(state)
 *  than maxAgeMs     claim transaction, as claim 1 did
 *  cached pick       read again in the same transaction and pick once more
 *  found nothing
 * ```
 *
 * The refresh runs inside the claim on purpose. A refresh outside it could read the passes before this host's own
 * last claim committed, and then put back a state that lacks that charge. With the refresh inside, a host that claims
 * alone picks exactly as it would without the cache.
 *
 * The cache only chooses which leaf to try first. Everything that decides whether a claim is allowed is still read
 * and locked in the claim transaction: limits, pauses, constraint keys, units and the job itself. A stale entry can
 * therefore cost fairness, never correctness:
 *
 * - **Charges of other hosts** reach this host at the next refresh. Each charge is written as
 *   `pass = greatest(pass + delta, final)`, so a stale view never moves a saved pass backwards.
 * - **New tenants** become visible at the next refresh. Notifications do not mark the cache stale: under load they
 *   arrive with nearly every job change, and would turn every claim back into a full read.
 * - **Stale pauses, limits and running counts** can make the cached pick skip every leaf. The claim then reads fresh
 *   state and picks once more, so a cache never turns available work into an empty claim.
 * - **Taken jobs** make a leaf come up empty. That leaf is dropped and its hint repaired, as without the cache.
 * - **An empty cached backlog** is never used: the claim reads fresh state instead.
 *
 * So the lag of one host behind the charges of other hosts is at most `maxAgeMs`. Set `maxAgeMs` to 0 to read on every
 * claim.
 *
 * @module
 */
import type * as fair from './fair.ts';

/** The pick state of one host's eligible set: what a claim reads, and keeps current in memory as it claims. */
export interface StateType {
	readonly backlog: fair.LeafType[];
	readonly saved: Map<string, fair.NodeType>;
	readonly running: Map<string, number>;
	/** Hinted leaves that held no job this host may take, in this transaction. Cleared when the state is put back. */
	readonly missed: Set<string>;
	/** The namespace's sweep settings, read with the rest of the state. */
	readonly sweep: fair.SweepType;
}

/** A cached state and the monotonic time it was read. */
export interface EntryType {
	readonly state: StateType;
	/** `performance.now()` when the rows behind this state were read. */
	readonly loaded: number;
}

/** Default age, in ms, after which a claim reads the pick state again instead of reusing it. */
export const defaultMaxAgeMs = 250;

/**
 * Per-host pick state, keyed by the host's eligible set. One entry is out at a time: {@link take} removes it, so two
 * claims of one store never change the same state at once. The second one reads fresh state.
 *
 * @example
 * ```ts
 * const cache = new Cache(250);
 * const entry = cache.take(key);   // undefined: read in the transaction
 * // ... claim with entry.state, commit ...
 * cache.put(key, entry.state, entry.loaded);
 * ```
 */
export class Cache {
	/** Age in ms after which {@link take} starts a background refresh. 0 turns the cache off. */
	readonly maxAgeMs: number;
	#entries = new Map<string, EntryType>();
	constructor(maxAgeMs: number = defaultMaxAgeMs) {
		if (!Number.isInteger(maxAgeMs) || maxAgeMs < 0 || maxAgeMs > 60_000) {
			throw new RangeError('The pick cache age is 0 to 60,000 ms.');
		}
		this.maxAgeMs = maxAgeMs;
	}
	/**
	 * Take the cached state of `key`, if a usable one exists: not older than {@link maxAgeMs}, and with leaves left.
	 * Otherwise the caller reads fresh state in its claim transaction.
	 */
	take(key: string): EntryType | undefined {
		if (this.maxAgeMs === 0) return;
		const entry = this.#entries.get(key);
		if (entry === undefined) return;
		this.#entries.delete(key);
		if (performance.now() - entry.loaded > this.maxAgeMs) return;
		// A cached backlog that ran dry may hide new work: read fresh state instead.
		return entry.state.backlog.length === 0 ? undefined : entry;
	}
	/** Put a state back after its claim committed. A newer state wins over an older one. */
	put(key: string, state: StateType, loaded: number): void {
		if (this.maxAgeMs === 0) return;
		const known = this.#entries.get(key);
		if (known !== undefined && known.loaded >= loaded) return;
		state.missed.clear();
		this.#entries.set(key, { state, loaded });
	}
	/** Drop every entry. */
	close(): void {
		this.#entries.clear();
	}
}

/** A stable key for one host's eligible set. */
export function key(eligible: {
	readonly definitions: readonly unknown[];
	readonly lineage: readonly unknown[];
	readonly affinity: unknown;
	readonly finalizer?: boolean;
}): string {
	return JSON.stringify([eligible.definitions, eligible.lineage, eligible.affinity, eligible.finalizer ?? null]);
}
