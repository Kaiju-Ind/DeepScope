/**
 * Shared limit keys and the rate rule both workflow stores use.
 *
 * A **constraint key** names a limit that lies across the tenant tree, such as one target host's politeness or one
 * proxy pool. An activity names up to {@link maxKeys} keys. A claim takes the activity only when every key has room:
 *
 * ```text
 *  org:a ── profile:x ──┐
 *                       ├── activity { constraints: ['host:example.com', 'proxy:pool-a'] }
 *  org:b ── profile:y ──┘          │                      │
 *                                  ▼                      ▼
 *                       host:example.com             proxy:pool-a
 *                       maxActive 2, 1 per second    maxActive 40
 * ```
 *
 * Keys are scheduling data, not work identity. They are **not** part of an instruction's fingerprint, so a program can
 * change its keys without a replay conflict. A key without a configured policy has no limit.
 *
 * Rates use the generic cell rate algorithm (GCRA). One saved instant, the theoretical arrival time (TAT), is the whole
 * state of a limit, so two hosts that check one key under its row lock always agree:
 *
 * ```text
 *  interval = 1000 / perSecond ms        tolerance = (burst - 1) * interval
 *  allowed  when tat - now <= tolerance
 *  then     tat := max(tat, now) + interval
 * ```
 *
 * @module
 */

/** Most units of one key a single activity may hold. */
export const maxUnits = 1_000_000;

/** Most keys one activity may name. */
export const maxKeys = 4;

/** Longest key, in UTF-16 code units. */
export const maxLength = 256;

/** A constraint key or policy that the store cannot save. */
export class ConstraintError extends TypeError {
	override readonly name = 'ConstraintError';
}

/** A rate: starts per second, and how many may start at once after an idle period. */
export interface RateType {
	/** Admitted starts per second. A fraction is allowed, down to 0.001 (one start per 1,000 seconds). */
	readonly perSecond: number;
	/** Starts allowed back to back after an idle period. At least 1. */
	readonly burst: number;
}

/**
 * Check an activity's constraint keys and return them sorted, unique and frozen. Sorted keys let every host lock
 * key rows in the same order, so two claims never wait on each other in a cycle.
 *
 * @throws {ConstraintError} When there are too many keys, or a key is empty, too long or holds a control character.
 */
export function check(keys: readonly string[]): readonly string[] {
	if (!Array.isArray(keys)) throw new ConstraintError('Constraint keys are an array of strings.');
	const unique = [...new Set(keys)];
	if (unique.length > maxKeys) throw new ConstraintError(`An activity names at most ${maxKeys} constraint keys.`);
	for (const key of unique) {
		if (typeof key !== 'string' || key.length === 0 || key.length > maxLength) {
			throw new ConstraintError(`A constraint key has 1 to ${maxLength} characters.`);
		}
		// deno-lint-ignore no-control-regex
		if (/[\u0000-\u001f\u007f]/.test(key)) {
			throw new ConstraintError('A constraint key cannot hold control characters.');
		}
	}
	return Object.freeze(unique.sort(compare));
}

/**
 * Check a rate and return it as stored integers: milli-starts per second and the burst.
 *
 * @throws {ConstraintError} When `perSecond` is not from 0.001 to 1,000,000, or `burst` is not a whole number from 1
 * to 1,000,000.
 */
export function rate(value: RateType): { readonly milli: number; readonly burst: number } {
	const milli = Math.round(value.perSecond * 1000);
	if (!Number.isFinite(value.perSecond) || milli < 1 || milli > 1e9) {
		throw new ConstraintError('A rate is from 0.001 to 1,000,000 starts per second.');
	}
	if (!Number.isInteger(value.burst) || value.burst < 1 || value.burst > 1e6) {
		throw new ConstraintError('A burst is a whole number from 1 to 1,000,000.');
	}
	return Object.freeze({ milli, burst: value.burst });
}

/**
 * Check an activity's demand against its keys and return it frozen, keys sorted. A key the activity names but the
 * demand omits holds 1 unit, so a demand only needs the keys that hold more.
 *
 * ```text
 *  constraints ['proxy:pool', 'host:example.com']   demand { 'proxy:pool': 2 }
 *  holds       proxy:pool 2 units, host:example.com 1 unit, while the attempt runs
 * ```
 *
 * @example
 * ```ts
 * import { constraint } from '@kaiju-ind/workflow';
 * constraint.demand(['proxy:pool'], { 'proxy:pool': 2 }); // { 'proxy:pool': 2 }
 * ```
 *
 * @throws {ConstraintError} When the demand names a key the activity does not name, or a units value is not a whole
 * number from 1 to {@link maxUnits}.
 */
export function demand(
	keys: readonly string[],
	value: Readonly<Record<string, number>>,
): Readonly<Record<string, number>> {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new ConstraintError('A demand is an object of units per constraint key.');
	}
	const named = new Set(keys);
	const result: Record<string, number> = {};
	for (const key of Object.keys(value).sort(compare)) {
		const units = value[key];
		if (!named.has(key)) throw new ConstraintError(`A demand names key ${key}, which the activity does not name.`);
		if (!Number.isInteger(units) || units! < 1 || units! > maxUnits) {
			throw new ConstraintError(`Units are a whole number from 1 to ${maxUnits}.`);
		}
		result[key] = units!;
	}
	return Object.freeze(result);
}

/** Units of `key` an activity holds: its demand for the key, or 1. */
export function units(value: Readonly<Record<string, number>> | null | undefined, key: string): number {
	return value?.[key] ?? 1;
}

/**
 * Apply one GCRA check. Times are epoch milliseconds. Returns the new TAT when a start is allowed now, or the
 * instant the next start becomes allowed.
 *
 * @example
 * ```ts
 * import { constraint } from '@kaiju-ind/workflow';
 * constraint.gcra({ tat: null, now: 0, milli: 1000, burst: 1 }); // { allowed: true, tat: 1000 }
 * constraint.gcra({ tat: 1000, now: 10, milli: 1000, burst: 1 }); // { allowed: false, retryAt: 1000 }
 * ```
 */
export function gcra(
	state: { readonly tat: number | null; readonly now: number; readonly milli: number; readonly burst: number },
): { readonly allowed: true; readonly tat: number } | { readonly allowed: false; readonly retryAt: number } {
	// 1,000,000 / milli is the interval in ms: 1 start per second is 1,000 milli and 1,000 ms.
	const interval = 1_000_000 / state.milli;
	const tolerance = (state.burst - 1) * interval;
	const tat = Math.max(state.tat ?? state.now, state.now);
	if (tat - state.now > tolerance) return { allowed: false, retryAt: tat - tolerance };
	return { allowed: true, tat: tat + interval };
}

/** Code-unit order, the same on every host whatever its locale. */
function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The constraint key that holds one resource session's borrows. A session lends its live resource, such as a browser,
 * to at most `maximumBorrows` callers at once. Configure the key with that number as `maxActive`, and name the key
 * on every activity that borrows the session, next to `placement.session` for its destination. A claim then
 * takes such an activity only while a borrow is free, so the session's `borrow` never refuses it as busy:
 *
 * ```text
 *  session s1 (maximumBorrows 4)  ──►  key session:s1  maxActive 4, share 2
 *    org:a activity { placement: session(s1), constraints: [session('s1')] }   holds 1 unit while it runs
 *    org:b activity { … }                                                       org:a can hold 2 at most
 * ```
 *
 * `share` on the key keeps one tenant from holding every borrow of a pool that tenants share.
 *
 * @example
 * ```ts ignore
 * await store.configureConstraint(constraint.session(id), { maxActive: 4, share: 2 }, { revision: 0 });
 * ```
 */
export function session(id: string): string {
	return check([`session:${id}`])[0]!;
}
