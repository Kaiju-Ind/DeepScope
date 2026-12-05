/**
 * Shared limit statements. A `constraints` row exists only for a configured key; a key without a row has no limit.
 *
 * A claim checks the keys of one candidate job in sorted order, each under its row lock:
 *
 * ```text
 * for key in job.constraints (sorted):
 *   row := lock(key)                       FOR UPDATE: hosts check one key's last free unit one at a time
 *   skip the job when row.paused
 *   skip the job when active(key) >= row.max_active
 *   skip the job when the GCRA rule refuses a start now (row.tat, row.rate_milli, row.burst, row.now)
 * advance(key, tat') for every rated key   only after every key has room, in the same transaction
 * ```
 *
 * `now` comes from the database clock, so every host applies the rate with one clock.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { json } from '@kaiju-ind/sql/postgres';
import { constraints, jobs } from '../schema/mod.ts';
import { clock } from './shared.ts';

const c = constraints.c;
const j = jobs.c;

/** One key's limits and rate state, locked, with the database time. */
export function lock(namespace: string, key: string, wait = true) {
	return sql.select({
		max_active: c.max_active,
		share: c.share,
		rate_milli: c.rate_milli,
		burst: c.burst,
		tat: c.tat,
		paused: c.paused,
		now: clock,
	}).from(constraints).where(c.namespace.eq(namespace), c.key.eq(key)).for(wait ? undefined : { skipLocked: true });
}

/** Running attempts that name `key`. */
export function active(namespace: string, key: string) {
	return sql.select({ active: sql.fn.count() }).from(jobs).where(
		j.namespace.eq(namespace),
		j.state.eq('claimed'),
		j.expires.gt(clock),
		json.contains(j.constraints, [key]),
	);
}

/** Save a key's new theoretical arrival time after a start was allowed. */
export function advance(namespace: string, key: string, tat: Temporal.Instant) {
	return sql.update(constraints, { tat }).where(c.namespace.eq(namespace), c.key.eq(key));
}

/** Configured keys among `keys`, unlocked, for inspection and the claim explanation. */
export function read(namespace: string, keys: readonly string[]) {
	return sql.select({
		key: c.key,
		max_active: c.max_active,
		share: c.share,
		rate_milli: c.rate_milli,
		burst: c.burst,
		tat: c.tat,
		paused: c.paused,
		revision: c.revision,
	}).from(constraints).where(c.namespace.eq(namespace), c.key.in(keys.length === 0 ? [''] : keys));
}

/**
 * Set a key's limits when its revision still matches. A missing row has revision 0. Returns the new revision, or
 * nothing when another operator changed the key first. A changed rate keeps the saved TAT, so a tightened limit
 * takes effect from the next start.
 */
export function configure(
	namespace: string,
	node: {
		key: string;
		maxActive: number | null;
		share: number | null;
		rateMilli: number | null;
		burst: number | null;
		paused: boolean;
		revision: number;
	},
) {
	const excluded = sql.excluded(constraints).c;
	return sql.insert(constraints, {
		namespace,
		key: node.key,
		max_active: node.maxActive,
		share: node.share,
		rate_milli: node.rateMilli,
		burst: node.burst,
		paused: node.paused,
		revision: node.revision + 1,
	}).onConflict({
		target: [c.namespace, c.key],
		action: 'update',
		set: {
			max_active: excluded.max_active,
			share: excluded.share,
			rate_milli: excluded.rate_milli,
			burst: excluded.burst,
			paused: excluded.paused,
			revision: excluded.revision,
		},
		where: c.revision.eq(node.revision),
	}).returning({ revision: c.revision });
}

/**
 * The saved rate state of one submit rate key, created on first use, with its new rate and the database time. The
 * upsert locks the row, so submits under one key check and advance the rate one at a time. A changed rate keeps the
 * saved TAT, as {@link configure} does.
 */
export function submit(namespace: string, key: string, rate: { milli: number; burst: number }) {
	const excluded = sql.excluded(constraints).c;
	return sql.insert(constraints, {
		namespace,
		key,
		max_active: null,
		share: null,
		rate_milli: rate.milli,
		burst: rate.burst,
		paused: false,
		revision: 0,
	}).onConflict({
		target: [c.namespace, c.key],
		action: 'update',
		set: { rate_milli: excluded.rate_milli, burst: excluded.burst },
	}).returning({ tat: c.tat, rate_milli: c.rate_milli, burst: c.burst, now: clock });
}
