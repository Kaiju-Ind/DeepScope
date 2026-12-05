/**
 * Generic cell rate algorithm (GCRA): a rate limit that keeps one number per key.
 *
 * Each start moves a theoretical arrival time (`tat`) forward by one interval (`1000 / perSecond` ms). A start is
 * allowed while `tat` is at most `burst - 1` intervals ahead of now. The state is one number, so the same check
 * works in memory and in one database column.
 *
 * ```text
 *  now ─┬──────── tat ──────────►     allowed when tat - now <= (burst - 1) * interval
 *       └── after a start: tat = max(tat, now) + interval
 * ```
 *
 * @module
 */
import type { RateType } from './types.ts';

/** Return whether a start is allowed now for this state. */
export function allowed(rate: RateType, tat: number | undefined, now: number): boolean {
	if (tat === undefined) return true;
	return tat - now <= (Math.max(1, rate.burst) - 1) * interval(rate);
}

/** Return the state after one start. Call only after `allowed()` returned true. */
export function advance(rate: RateType, tat: number | undefined, now: number): number {
	return Math.max(tat ?? now, now) + interval(rate);
}

/** Milliseconds between starts at the average rate. */
export function interval(rate: RateType): number {
	return 1000 / rate.perSecond;
}

/** Reject an unusable rate before it reaches a node. */
export function assert(rate: RateType): void {
	if (
		!(rate.perSecond > 0) || !Number.isFinite(rate.perSecond) || !Number.isSafeInteger(rate.burst) || rate.burst < 1
	) {
		throw new RangeError('A rate needs perSecond > 0 and an integer burst >= 1.');
	}
}
