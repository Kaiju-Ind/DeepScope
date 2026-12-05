/**
 * Why a job is not running, as a pure function over rows read in one snapshot.
 *
 * A ready job waits for several independent reasons. An operator needs all of them, not only the first, because
 * clearing one limit can reveal the next:
 *
 * ```text
 *  job ── state ready? ── due now? ── run paused? ── every node on its path ── every constraint key ── its turn
 *            │               │            │             paused | full | rate       paused | full | rate     │
 *         'state'        'not_due'    'run_paused'      'node'                     'key'               'eligible'
 * ```
 *
 * `eligible` means no saved limit holds the job back. It still waits for a host with a free slot and for its fair
 * turn; `ahead` counts the ready jobs before it at the same leaf. The result reads saved state only. It never takes a
 * lock and grants no execution authority, so it can be stale by the time an operator reads it.
 *
 * @module
 */
import type { Temporal } from '@kaiju-ind/duration/temporal';
import { constraint, partition } from '@kaiju-ind/workflow';

/** One limit row as a snapshot read it: a fairness node or a constraint key. */
export interface LimitType {
	readonly paused: boolean;
	readonly max_active: number | null;
	/** Most units one tenant holds at once; see {@link ShareType}. Missing for rows read before revision 9. */
	readonly share?: number | null;
	readonly rate_milli: number | null;
	readonly burst: number | null;
	readonly tat: Temporal.Instant | null;
}

/** Why one limit holds a job back. */
export type CauseType =
	| { readonly cause: 'paused' }
	| { readonly cause: 'concurrency'; readonly active: number; readonly limit: number }
	| { readonly cause: 'share'; readonly tenant: string; readonly active: number; readonly limit: number }
	| { readonly cause: 'rate'; readonly retryAt: Temporal.Instant };

/** One reason a job is not running now. */
export type ReasonType =
	| { readonly kind: 'state'; readonly state: string }
	| { readonly kind: 'not_due'; readonly at: Temporal.Instant }
	| { readonly kind: 'run_paused' }
	| ({ readonly kind: 'node'; readonly path: readonly string[] } & CauseType)
	| ({ readonly kind: 'key'; readonly key: string } & CauseType);

/** The explanation of one job. */
export interface ExplanationType {
	/** True when no saved limit holds the job back. It still needs a host slot and its fair turn. */
	readonly eligible: boolean;
	/** Every reason found, path nodes root first, then keys in sorted order. Empty when `eligible`. */
	readonly reasons: readonly ReasonType[];
	/** Ready jobs before this one at the same leaf, by due time then ID. */
	readonly ahead: number;
}

/** What `explain` needs about one job. */
export interface JobFactsType {
	readonly state: string;
	readonly available: Temporal.Instant;
	readonly leaf: string;
	readonly constraints: readonly string[];
	readonly finalizer: boolean;
	readonly runPaused: boolean;
	readonly now: Temporal.Instant;
	readonly ahead: number;
}

/** The units of a key's `share` that the job's tenant holds, counted as the job's own `active` is. */
export interface ShareType {
	readonly tenant: string;
	readonly active: number;
	readonly limit: number;
}

/**
 * Explain one job. `nodes` and `keys` hold the saved rows found for the job's path and keys; a missing row has no
 * limit. `active` holds running attempts per node path or key.
 * `shares` holds, per key with a `share`, what the job's tenant holds of it.
 *
 * @example
 * ```ts ignore
 * explain(facts, new Map([['band:3␟org:a', { paused: true, … }]]), new Map(), new Map());
 * // { eligible: false, reasons: [{ kind: 'node', path: ['band:3', 'org:a'], cause: 'paused' }], ahead: 0 }
 * ```
 */
export function explain(
	job: JobFactsType,
	nodes: ReadonlyMap<string, LimitType>,
	keys: ReadonlyMap<string, LimitType>,
	active: ReadonlyMap<string, number>,
	shares: ReadonlyMap<string, ShareType> = new Map(),
): ExplanationType {
	const reasons: ReasonType[] = [];
	if (job.state !== 'ready') reasons.push({ kind: 'state', state: job.state });
	if (job.available.epochMilliseconds > job.now.epochMilliseconds) reasons.push({ kind: 'not_due', at: job.available });
	if (job.runPaused && !job.finalizer) reasons.push({ kind: 'run_paused' });
	for (const path of partition.prefixes(job.leaf)) {
		const row = nodes.get(path);
		if (row === undefined) continue;
		for (const cause of causes(row, active.get(path) ?? 0, job.now)) {
			reasons.push({ kind: 'node', path: partition.decode(path), ...cause });
		}
	}
	for (const key of constraint.check(job.constraints)) {
		const row = keys.get(key);
		if (row === undefined) continue;
		for (const cause of causes(row, active.get(key) ?? 0, job.now)) reasons.push({ kind: 'key', key, ...cause });
		const share = shares.get(key);
		if (share !== undefined && share.active >= share.limit) {
			reasons.push({
				kind: 'key',
				key,
				cause: 'share',
				tenant: share.tenant,
				active: share.active,
				limit: share.limit,
			});
		}
	}
	return Object.freeze({ eligible: reasons.length === 0, reasons: Object.freeze(reasons), ahead: job.ahead });
}

/** Every cause one limit row has to hold a job back now. */
function causes(row: LimitType, active: number, now: Temporal.Instant): CauseType[] {
	const found: CauseType[] = [];
	if (row.paused) found.push({ cause: 'paused' });
	if (row.max_active !== null && active >= row.max_active) {
		found.push({ cause: 'concurrency', active, limit: row.max_active });
	}
	if (row.rate_milli !== null) {
		const result = constraint.gcra({
			tat: row.tat?.epochMilliseconds ?? null,
			now: now.epochMilliseconds,
			milli: row.rate_milli,
			burst: row.burst ?? 1,
		});
		if (!result.allowed) {
			found.push({
				cause: 'rate',
				retryAt: now.add({ milliseconds: Math.ceil(result.retryAt - now.epochMilliseconds) }),
			});
		}
	}
	return found;
}
