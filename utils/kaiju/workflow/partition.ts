/**
 * Fairness partitions: where a run sits in the tenant tree that shares workers fairly.
 *
 * A **partition** is a path of opaque segments, root first, such as `['org:acme', 'profile:eng']`. A tenant is any
 * prefix of a path, so an organization, a department, an endpoint or one operation can each be a tenant. The store
 * puts every job of a run under its **priority band**, then the run's partition:
 *
 * ```text
 *                     (namespace)
 *          ┌──────────────┼──────────────┐
 *       band:1          band:3         band:5         priority 1 (first) .. 5 (last), default 3
 *                   ┌──────┴──────┐
 *               org:acme        org:zed               partition[0]
 *            ┌─────┴──────┐
 *     profile:eng   profile:sales                     partition[1]
 * ```
 *
 * Workers pick the eligible child with the lowest virtual pass at each level, so a busy org cannot starve other
 * orgs, and a busy profile cannot starve other profiles of the same org. See `@kaiju-ind/scheduler/fair` for the
 * same algorithm in memory.
 *
 * Partition and priority are **not** part of a run's admission identity. A caller can change its tree layout without
 * conflicts on resubmission; the first admission's values are saved.
 *
 * @example
 * ```ts ignore
 * await client.trigger(Job, input, {
 * 	scope: 'acme',
 * 	key: 'op-123',
 * 	partition: ['org:acme', 'profile:eng', 'endpoint:fast'],
 * 	priority: 2,
 * });
 * ```
 *
 * @module
 */

/** Priority bands. 1 is served first. With weighted bands every band still gets a share. */
export type PriorityType = 1 | 2 | 3 | 4 | 5;

/** The band of a run that names none. */
export const defaultPriority: PriorityType = 3;

/** The partition of a run that names none. */
export const defaultPartition: readonly string[] = Object.freeze(['default']);

/** Most segments a run's partition may have. The band adds one more level above them. */
export const maxDepth = 5;

/** Longest segment, in UTF-16 code units. */
export const maxSegment = 128;

/** Joins segments in a stored key. Callers cannot use it inside a segment. */
export const separator = '\u001f';

/** Band weights in milli-units: 64:16:4:2:1, so band 5 still gets work while band 1 is busy. */
export const bandWeights: readonly number[] = Object.freeze([64_000, 16_000, 4_000, 2_000, 1_000]);

/** Weight of a node without a configured weight, in milli-units. Every node below a band uses it until configured. */
export const defaultWeight = 1_000;

/** Lightest weight a band may have, in milli-units. */
export const bandFloor = 1_000;

/** Heaviest weight a band may have, in milli-units. With the floor, the busiest band takes at most 64 parts in 65. */
export const bandCeiling = 64_000;

/** A partition or priority that the store cannot save. */
export class PartitionError extends TypeError {
	override readonly name = 'PartitionError';
}

/**
 * Check a partition path and return a frozen copy.
 *
 * @throws {PartitionError} When the path is empty, too deep, or has an empty, too long or reserved segment.
 */
export function check(path: readonly string[]): readonly string[] {
	if (!Array.isArray(path) || path.length === 0 || path.length > maxDepth) {
		throw new PartitionError(`A partition has 1 to ${maxDepth} segments.`);
	}
	for (const segment of path) {
		if (typeof segment !== 'string' || segment.length === 0 || segment.length > maxSegment) {
			throw new PartitionError(`A partition segment has 1 to ${maxSegment} characters.`);
		}
		if (segment.includes(separator)) throw new PartitionError('A partition segment cannot contain U+001F.');
		if (segment.startsWith('band:')) throw new PartitionError('The band: prefix is reserved for priority bands.');
	}
	return Object.freeze([...path]);
}

/**
 * Check a priority band.
 *
 * @throws {PartitionError} When the value is not an integer from 1 to 5.
 */
export function priority(value: number): PriorityType {
	if (!Number.isInteger(value) || value < 1 || value > 5) throw new PartitionError('A priority is 1 to 5.');
	return value as PriorityType;
}

/**
 * Check a policy for a band node. Lower bands must never stop completely: urgent work may take most of the capacity,
 * not all of it. A band therefore takes only a weight from {@link bandFloor} to {@link bandCeiling}. A pause, a
 * running-attempt limit or a rate on a band could stop it, so they are refused. Set those on tenant nodes below a
 * band instead.
 *
 * With five bands at the bounds (one at the ceiling, four at the floor), the lightest band still gets 1 claim in
 * 68 while the others are busy. Aging (`vtime`) is always on, so a band that was idle re-enters at once.
 *
 * @throws {PartitionError} When the policy holds anything other than a bounded weight.
 */
export function band(policy: {
	readonly weight?: number;
	readonly maxActive?: number;
	readonly paused?: boolean;
	readonly rate?: unknown;
}): void {
	if (policy.paused || policy.maxActive !== undefined || policy.rate !== undefined) {
		throw new PartitionError('A band takes only a weight, so no band can stop completely.');
	}
	if (
		policy.weight !== undefined &&
		(!Number.isInteger(policy.weight) || policy.weight < bandFloor || policy.weight > bandCeiling)
	) {
		throw new PartitionError(`A band weight is from ${bandFloor} to ${bandCeiling} milli-units.`);
	}
}

/** Encode segments as one stored key. */
export function encode(path: readonly string[]): string {
	return path.join(separator);
}

/** Decode a stored key into segments. The empty key is the root. */
export function decode(key: string): readonly string[] {
	return key === '' ? [] : key.split(separator);
}

/** The stored leaf key of a job: its band, then its run's partition, then segments the activity appends. */
export function leaf(band: PriorityType, path: readonly string[], extra: readonly string[] = []): string {
	return encode([`band:${band}`, ...path, ...extra]);
}

/**
 * The stored keys of every node from the band down to the leaf, shortest first. The root (`''`) is not included.
 *
 * @example
 * ```ts
 * import { partition } from '@kaiju-ind/workflow';
 * partition.prefixes(partition.leaf(3, ['org:a', 'p:x'])); // ['band:3', 'band:3␟org:a', 'band:3␟org:a␟p:x']
 * ```
 */
export function prefixes(key: string): readonly string[] {
	if (key === '') return [];
	// One pass over the key: each separator ends one prefix. A claim calls this for every backlogged leaf, so it
	// avoids building and joining a segment array per prefix.
	const result: string[] = [];
	for (let at = key.indexOf(separator); at !== -1; at = key.indexOf(separator, at + 1)) result.push(key.slice(0, at));
	result.push(key);
	return result;
}

/** The weight a node has when nothing is configured: the band weight for a band, otherwise {@link defaultWeight}. */
export function weightOf(key: string): number {
	const segments = decode(key);
	if (segments.length === 1 && segments[0]!.startsWith('band:')) {
		return bandWeights[Number(segments[0]!.slice(5)) - 1] ?? defaultWeight;
	}
	return defaultWeight;
}
