/**
 * Backlog hint statements. The `backlog` table says where ready jobs may wait, so a claim can pick a fair leaf
 * without counting every ready job in the namespace:
 *
 * ```text
 *  before   select leaf, count(*), min(available) from jobs join runs … group by leaf   (every ready job, per claim)
 *  after    select leaf, min(head) from backlog where head <= now … group by leaf          (one row per leaf)
 * ```
 *
 * The hint may be stale in one direction only: a row can outlive its jobs, but a ready job always has a row whose
 * `head` is at or before its `available`. A trigger on `jobs` keeps that rule for every writer. A claim that finds no
 * job at a hinted leaf runs {@link oldest} and then {@link drop} or {@link raise}, guarded by the row's `version`.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { json, types } from '@kaiju-ind/sql/postgres';
import { backlog, jobs } from '../schema/mod.ts';
import { clock } from './shared.ts';

const b = backlog.c;
const j = jobs.c;

/** What a host may run, as far as the hint can tell: its definitions and, optionally, only finalizers. */
export interface HintType {
	readonly definitions: readonly unknown[];
	readonly finalizer?: boolean;
}

/**
 * Leaves whose hint says a due job may wait for this host, with the earliest hinted `head` of each in milliseconds
 * since the epoch. A plain number decodes much faster than an instant, and a claim reads one row per backlogged leaf.
 */
export function ready(namespace: string, host: HintType) {
	const d = json.elements(sql.value(host.definitions, types.jsonb()), 'd');
	const head = sql.fn.epochMilliseconds(sql.coalesce(sql.min(b.head), clock));
	return sql.select({ leaf: b.leaf, head }).from(backlog).where(
		b.namespace.eq(namespace),
		b.head.lte(clock),
		sql.exists(sql.select({}).from(d).where(d.c.value.eq(b.definition))),
		...(host.finalizer === undefined ? [] : [b.finalizer.eq(host.finalizer)]),
	).groupBy(b.leaf);
}

/**
 * The hint rows of one leaf that this host may run, with the version a repair must match.
 *
 * It locks the rows it returns and skips rows another transaction holds. Two claims that miss the same leaves in a
 * different order would otherwise wait on each other's repairs and deadlock. A skipped row is left for a later miss.
 */
export function rows(namespace: string, leaf: string, host: HintType) {
	const d = json.elements(sql.value(host.definitions, types.jsonb()), 'd');
	return sql.select({ definition: b.definition, finalizer: b.finalizer, head: b.head, version: b.version }).from(
		backlog,
	).where(
		b.namespace.eq(namespace),
		b.leaf.eq(leaf),
		sql.exists(sql.select({}).from(d).where(d.c.value.eq(b.definition))),
		...(host.finalizer === undefined ? [] : [b.finalizer.eq(host.finalizer)]),
	).for({ skipLocked: true });
}

/** One hint row's key. `fallback` is the leaf of jobs saved without one. */
export interface KeyType {
	readonly leaf: string;
	readonly definition: unknown;
	readonly finalizer: boolean;
	readonly fallback: string;
}

/**
 * The oldest `available` among the ready jobs a hint row covers, due or not, for every host, and the database clock.
 * `head` is NULL when no ready job is left.
 * It ignores placement, pauses and run locks on purpose: those keep a job from one claim, not from the backlog.
 */
export function oldest(namespace: string, key: KeyType) {
	const leaf = key.leaf === key.fallback ? sql.or(j.leaf.eq(key.leaf), j.leaf.isNull()) : j.leaf.eq(key.leaf);
	return sql.select({ head: sql.min(j.available), now: clock }).from(jobs).where(
		j.namespace.eq(namespace),
		j.state.eq('ready'),
		leaf,
		j.definition.eq(sql.value(key.definition, types.jsonb())),
		j.finalizer.eq(key.finalizer),
	);
}

function same(namespace: string, key: KeyType, version: number) {
	return [
		b.namespace.eq(namespace),
		b.leaf.eq(key.leaf),
		b.definition.eq(sql.value(key.definition, types.jsonb())),
		b.finalizer.eq(key.finalizer),
		b.version.eq(version),
	] as const;
}

/**
 * Delete a hint row that covers no ready job, only when its version still matches. A job made ready at the same time
 * bumps the version first or waits for this delete to commit, so its row is never lost.
 */
export function drop(namespace: string, key: KeyType, version: number) {
	return sql.remove(backlog).where(...same(namespace, key, version));
}

/** Raise a hint row's `head` to the oldest ready job it covers, only when its version still matches. */
export function raise(namespace: string, key: KeyType, version: number, head: Temporal.Instant) {
	return sql.update(backlog, { head }).where(...same(namespace, key, version), b.head.lt(head));
}
