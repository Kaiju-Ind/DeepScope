/**
 * Fairness tree statements. A row exists for each node that was charged or configured; a missing row means pass 0,
 * the default weight and no limits.
 *
 * Workers only ever add to `pass`. Two hosts that charge one node at the same time both count:
 *
 * ```text
 * insert (path, pass = start + delta, vtime = v)
 *   on conflict do update set pass = greatest(pass + delta, excluded.pass), vtime = greatest(vtime, excluded.vtime)
 * ```
 *
 * `greatest(saved + delta, start + delta)` is `greatest(saved, start) + delta`: the charge starts from the higher of
 * the saved pass and the pass the claim saw, so a concurrent charge is never lost. `vtime` only moves forward.
 *
 * @module
 */
import * as sql from '@kaiju-ind/sql/postgres';
import { types } from '@kaiju-ind/sql/postgres';
import { jobs, partitions } from '../schema/mod.ts';
import { clock } from './shared.ts';

const p = partitions.c;
const j = jobs.c;

/** Saved nodes among `paths`. */
export function read(namespace: string, paths: readonly string[]) {
	return sql.select({
		path: p.path,
		weight: p.weight,
		pass: p.pass,
		vtime: p.vtime,
		paused: p.paused,
		max_active: p.max_active,
		rate_milli: p.rate_milli,
		burst: p.burst,
		tat: p.tat,
	}).from(
		partitions,
	).where(
		p.namespace.eq(namespace),
		p.path.in(paths.length === 0 ? [''] : paths),
	);
}

/** Add one claim's stride to a node, creating the row on first charge. */
export function charge(
	namespace: string,
	node: { path: string; depth: number; start: number; delta: number; vtime: number },
) {
	const excluded = sql.excluded(partitions).c;
	return sql.insert(partitions, {
		namespace,
		path: node.path,
		depth: node.depth,
		pass: node.start + node.delta,
		vtime: node.vtime,
	}).onConflict({
		target: [p.namespace, p.path],
		action: 'update',
		set: {
			pass: sql.fn.greatest(sql.add(p.pass, sql.value(node.delta, types.long)), excluded.pass),
			vtime: sql.fn.greatest(p.vtime, excluded.vtime),
		},
	});
}

/** `div(a, b)`: integer division rounded toward zero, as `fair.stride` rounds. */
const div = sql.declare('div', [types.long, types.long], types.long);

/**
 * Move the saved pass of each node on one settled job's path by the stride of a signed cost `correction`, never below
 * 0. A node without a row was never charged, so it has nothing to correct and is not created. `nodes` gives each path
 * with the weight the node has when its row saves none, which is how the claim computed its stride:
 *
 * ```text
 * pass := greatest(0, pass + div(scale * correction, coalesce(weight, default weight of path)))
 * ```
 *
 * One statement for the whole path. The subquery locks the rows in key order first. On one path, key order is also
 * depth order, so the rows lock in the order claims lock them.
 */
export function correct(
	namespace: string,
	nodes: readonly { readonly path: string; readonly weight: number }[],
	stride: number,
) {
	const paths = nodes.map((node) => node.path);
	const locked = partitions.as('locked');
	// Only a band node has a default weight of its own; every other node shares the default of the last path.
	const fallback = nodes.reduce<sql.Expr<number, typeof partitions.key>>(
		(otherwise, node) =>
			node.weight === nodes.at(-1)!.weight
				? otherwise
				: sql.choose(p.path.eq(node.path), sql.value(node.weight, types.long), otherwise),
		sql.value(nodes.at(-1)?.weight ?? 1, types.long),
	);
	return sql.update(partitions, {
		pass: sql.fn.greatest(
			sql.value(0, types.long),
			sql.add(p.pass, div(sql.value(stride, types.long), sql.coalesce(p.weight, fallback))),
		),
	}).where(
		p.namespace.eq(namespace),
		p.path.in(
			sql.select({ path: locked.c.path }).from(locked).where(
				locked.c.namespace.eq(namespace),
				locked.c.path.in(paths.length === 0 ? [''] : paths),
			).orderBy(locked.c.path).for(),
		),
	);
}

/** Save a rated node's new theoretical arrival time after a start was allowed. */
export function advance(namespace: string, path: string, tat: Temporal.Instant) {
	return sql.update(partitions, { tat }).where(p.namespace.eq(namespace), p.path.eq(path));
}

/** Running attempts per leaf, for nodes with a `max_active` limit. A NULL leaf is counted by the caller. */
export function actives(namespace: string) {
	return sql.select({ leaf: j.leaf, ready: sql.fn.count() }).from(jobs).where(
		j.namespace.eq(namespace),
		j.state.eq('claimed'),
		j.expires.gt(clock),
	).groupBy(j.leaf);
}

/**
 * One limited node's row, locked so hosts check and take its last free units one at a time. `now` is the database
 * clock, for the GCRA rate rule.
 */
export function lock(namespace: string, path: string, wait = true) {
	return sql.select({
		max_active: p.max_active,
		paused: p.paused,
		rate_milli: p.rate_milli,
		burst: p.burst,
		tat: p.tat,
		now: clock,
	}).from(partitions).where(
		p.namespace.eq(namespace),
		p.path.eq(path),
	).for(wait ? undefined : { skipLocked: true });
}

/**
 * Running attempts under one node: at `path` itself or below it. `below` is `path` followed by the separator, and
 * `fallback` is the leaf of jobs saved without one.
 */
export function active(namespace: string, node: { path: string; below: string; fallback: string }) {
	const leaf = sql.coalesce(j.leaf, sql.value(node.fallback, types.text()));
	return sql.select({ active: sql.fn.count() }).from(jobs).where(
		j.namespace.eq(namespace),
		j.state.eq('claimed'),
		j.expires.gt(clock),
		sql.or(leaf.eq(node.path), sql.fn.startsWith(leaf, node.below)),
	);
}

/**
 * Set a node's weight and limits when its revision still matches. A missing row has revision 0. Returns the new
 * revision, or nothing when another operator changed the node first.
 */
export function configure(
	namespace: string,
	node: {
		path: string;
		depth: number;
		weight: number | null;
		maxActive: number | null;
		rateMilli: number | null;
		burst: number | null;
		paused: boolean;
		revision: number;
	},
) {
	const excluded = sql.excluded(partitions).c;
	return sql.insert(partitions, {
		namespace,
		path: node.path,
		depth: node.depth,
		weight: node.weight,
		max_active: node.maxActive,
		rate_milli: node.rateMilli,
		burst: node.burst,
		paused: node.paused,
		revision: node.revision + 1,
	}).onConflict({
		target: [p.namespace, p.path],
		action: 'update',
		set: {
			weight: excluded.weight,
			max_active: excluded.max_active,
			rate_milli: excluded.rate_milli,
			burst: excluded.burst,
			paused: excluded.paused,
			revision: excluded.revision,
		},
		where: p.revision.eq(node.revision),
	}).returning({ revision: p.revision });
}
