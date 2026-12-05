/**
 * Unit statements for constraint keys with `max_active`. A key's limit is a set of unit rows, and a claim holds a
 * unit by writing its job into a free row it locked. Hosts lock different free rows with `SKIP LOCKED`, so a key
 * shared by every tenant is never one hot row that all claims queue on:
 *
 * ```text
 *  claim of a job that holds 2 units of proxy:pool (max_active 40)
 *    free(key, max 40, units 2)    lock 2 rows that look free, skipping rows another claim holds
 *    confirm(key, those rows)      read them again with a new snapshot; a row held meanwhile is dropped
 *      still short?                lock more (at most 3 rounds), else skip the job; rows unlock at commit
 *    hold(key, slots, job, gen)    write the job and generation into those rows
 * ```
 *
 * No statement frees a unit. A unit is free once its job stops holding it (see `capacity` in `schema/tables.ts`), so
 * settle, cancel and lease recovery free units without writing here.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { types } from '@kaiju-ind/sql/postgres';
import { capacity, jobs } from '../schema/mod.ts';
import { clock } from './shared.ts';

const s = capacity.c;
const j = jobs.c;

/** Whether the job named by a unit row no longer holds it. */
const released = sql.or(
	s.job.isNull(),
	j.id.isNull(),
	j.generation.ne(s.generation),
	j.state.ne('claimed'),
	j.expires.lte(clock),
);

/**
 * Lock up to `units` units of `key` below `limit` that look free, lowest first, skipping units another claim holds
 * and the units in `skip`.
 *
 * "Look free" because the lock can see a newer unit row than its snapshot. When another claim holds a unit and
 * commits between this statement's snapshot and its lock, PostgreSQL rechecks the newer row against the old jobs
 * row, which can call a held unit free. {@link confirm} reads the locked units again with a new snapshot.
 */
export function free(namespace: string, key: string, limit: number, units: number, skip: readonly number[]) {
	return sql.select({ slot: s.slot }).from(capacity).leftJoin(
		jobs,
		sql.and(j.namespace.eq(s.namespace), j.id.eq(s.job)),
	)
		.where(
			s.namespace.eq(namespace),
			s.key.eq(key),
			s.slot.lt(limit),
			released,
			...(skip.length === 0 ? [] : [sql.not(s.slot.in(skip))]),
		)
		.orderBy(s.slot).limit(units).for({ of: [capacity], skipLocked: true });
}

/**
 * The units among `slots`, already locked by this transaction, that are really free. A new statement has a new
 * snapshot under READ COMMITTED, so it sees every claim that committed before the lock.
 */
export function confirm(namespace: string, key: string, slots: readonly number[]) {
	return sql.select({ slot: s.slot }).from(capacity).leftJoin(
		jobs,
		sql.and(j.namespace.eq(s.namespace), j.id.eq(s.job)),
	)
		.where(s.namespace.eq(namespace), s.key.eq(key), s.slot.in(slots.length === 0 ? [-1] : slots), released)
		.orderBy(s.slot);
}

/** Hold the locked units `slots` of `key` for one claim of a job. */
export function hold(
	namespace: string,
	key: string,
	slots: readonly number[],
	job: { readonly id: string; readonly generation: number },
) {
	return sql.update(capacity, { job: job.id, generation: job.generation }).where(
		s.namespace.eq(namespace),
		s.key.eq(key),
		s.slot.in(slots.length === 0 ? [-1] : slots),
	);
}

/** Add the unit rows `0 .. limit - 1` that `key` lacks. Rows above a lowered limit stay, unused, for a later raise. */
export function seed(namespace: string, key: string, limit: number) {
	if (limit <= 0) return undefined;
	return sql.insert(
		capacity,
		sql.select({
			namespace: sql.value(namespace, types.text()),
			key: sql.value(key, types.text()),
			slot: series(sql.value(0, types.integer), sql.value(limit - 1, types.integer)),
			job: sql.value(null, capacity.columns.job.type),
			generation: sql.value(null, capacity.columns.generation.type),
		}),
	).onConflict({ action: 'nothing' });
}

/** `generate_series(first, last)` in a select list: one row per integer. */
const series = sql.declare('generate_series', [types.integer, types.integer], types.integer);

/** Units of `key` below `limit` that a claim holds now, for inspection. */
export function held(namespace: string, key: string, limit: number) {
	return sql.select({ held: sql.fn.count() }).from(capacity).leftJoin(
		jobs,
		sql.and(j.namespace.eq(s.namespace), j.id.eq(s.job)),
	).where(s.namespace.eq(namespace), s.key.eq(key), s.slot.lt(limit), sql.not(released));
}
