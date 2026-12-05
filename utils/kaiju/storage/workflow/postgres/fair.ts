/**
 * The fair pick of the PostgreSQL workflow store, as pure functions over rows read in the claim transaction.
 *
 * A claim reads two things: the leaves that hold ready jobs this host may run, and the `partitions` rows of every
 * node above them. It then walks the tree from the root and, at each level, enters the backlogged child with the
 * lowest **effective pass**:
 *
 * ```text
 *  effective(child) = max(child.pass, parent.vtime)      vtime = start pass of the parent's last charged child
 *
 *  root ── band:3 ──┬── org:a (pass 40) ──┬── profile:x (pass 12)
 *                   │                     └── profile:y (pass 9)   ← entered after org:b's turn comes round
 *                   └── org:b (pass 31)   ← lowest under band:3, so org:b's leaf is tried first
 * ```
 *
 * A claimed job adds a stride of `2^20 * cost / weight` to every node on its path (see {@link charges}). A node with
 * twice the weight therefore advances half as fast and is entered twice as often. `vtime` stops a node that was idle
 * for a long time from saving credit: it re-enters at the level its siblings reached, not far below it.
 *
 * `@kaiju-ind/scheduler/fair` runs the same rules in memory, and the two pick in the same order. The root's `vtime`
 * lives in a row with the empty key. Rows are written only at levels where children compete, so a namespace with
 * one busy tenant writes no fairness rows at all.
 *
 * @module
 */
import * as scheduler from '@kaiju-ind/scheduler/fair';
import { partition } from '@kaiju-ind/workflow';

/** Multiplier that keeps strides integers for weights down to 1/1000. Same value as the in-memory scheduler. */
export const scale = 2 ** 20;

/** The default leaf key, used for jobs saved before leaves existed. */
export const defaultLeaf: string = partition.leaf(partition.defaultPriority, partition.defaultPartition);

/** One leaf that holds ready jobs a host may run. */
export interface LeafType {
	/** Leaf key: band, partition and appended segments, joined by U+001F. */
	readonly leaf: string;
	/** Ready jobs at the leaf that the host may run. */
	readonly ready: number;
	/** When the oldest ready job at the leaf became available, in ms since the epoch. Missing means unknown. */
	readonly head?: number;
}

/** One saved tree node. Nodes without a row have pass 0, vtime 0, default weight and no limits. */
export interface NodeType {
	readonly path: string;
	readonly weight: number | null;
	readonly pass: number;
	readonly vtime: number;
	readonly paused: boolean;
	/** Most running attempts under this node; NULL for no limit. */
	readonly max_active?: number | null;
	/** Admitted starts per second times 1000; NULL for no rate. */
	readonly rate_milli?: number | null;
}

/**
 * Saved node rows, as a list or as a map by path. A claim keeps its rows in a map already, so passing the map avoids
 * building a new one for every pick: with 10,000 saved nodes that copy cost more than the pick itself.
 */
export type SavedType = readonly NodeType[] | ReadonlyMap<string, NodeType>;

/** The saved rows by path, reusing a map that is already keyed by path. */
function byPath(rows: SavedType): ReadonlyMap<string, NodeType> {
	return rows instanceof Map ? rows : new Map((rows as readonly NodeType[]).map((row) => [row.path, row]));
}

/**
 * One row update a claim writes. The saved pass becomes `max(pass, start) + delta`, and the saved vtime becomes
 * `max(vtime, vtime')`. The root row only moves vtime; the leaf row only moves pass.
 */
export interface ChargeType {
	readonly path: string;
	readonly depth: number;
	/** Effective pass when charged. */
	readonly start: number;
	/** Stride of this claim at this node; 0 for the root. */
	readonly delta: number;
	/** Start pass of the child charged under this node; 0 for the leaf. */
	readonly vtime: number;
}

/** Stride of one charge: `scale * cost / weight`, rounded toward zero. */
export function stride(cost: number, weight: number): number {
	return Math.trunc(scale * cost / weight);
}

/**
 * A job's charge: its dominant share of the capacity, in plain jobs. The capacity is the claiming host's activity
 * slots plus the `max_active` of each limited key the job names; a job holds 1 slot and its demand of each key. The
 * share is computed by `cost.of` of the in-memory scheduler, then divided by the share of one slot, so a plain job
 * still costs exactly 1 and the passes already saved keep their scale:
 *
 * ```text
 *  host 8 slots, proxy:pool 40      demand { proxy:pool: 2 }   share max(1/8, 2/40)  = 1/8   cost 1
 *  host 8 slots, proxy:pool 40      demand { proxy:pool: 10 }  share max(1/8, 10/40) = 1/4   cost 2
 *  host 8 slots, host:x 2           demand { host:x: 1 }       share max(1/8, 1/2)   = 1/2   cost 4
 *  host 8 slots, units tabs 8       demand { tabs: 4 }         share max(1/8, 4/8)   = 1/2   cost 4
 * ```
 *
 * `units` are the host's own dimensions (`TakeOptions.units`). Unlike a key, a dimension the demand omits holds 0.
 *
 * A tenant whose jobs hold a scarce key therefore advances its pass faster and gets fewer turns, so it cannot take
 * more than its share of that key.
 */
export function dominant(
	demand: Readonly<Record<string, number>> | null,
	capacity: Readonly<Record<string, number>>,
	slots: number,
	units: Readonly<Record<string, number>> = {},
): number {
	const total: Record<string, number> = { slot: Math.max(1, slots) };
	const held: Record<string, number> = { slot: 1 };
	for (const [key, limit] of Object.entries(capacity)) {
		// Keys get a prefix so a key named `slot` cannot replace the slot dimension.
		total[`key:${key}`] = limit;
		held[`key:${key}`] = demand?.[key] ?? 1;
	}
	// Host unit dimensions count only when the job names them: a fetch that opens no tab holds no tab.
	for (const [unit, limit] of Object.entries(units)) {
		const amount = demand?.[unit] ?? 0;
		if (amount <= 0 || limit <= 0) continue;
		total[`unit:${unit}`] = limit;
		held[`unit:${unit}`] = amount;
	}
	return scheduler.cost.of(held, total) / scheduler.cost.of({ slot: 1 }, { slot: total.slot! });
}

interface TreeNode {
	readonly key: string;
	readonly depth: number;
	readonly children: Map<string, TreeNode>;
	ready: number;
	/** Oldest head under this node; `Infinity` when unknown. */
	head: number;
	/** Ready jobs at this exact key, not below it. */
	own: number;
	/** Oldest head of the jobs at this exact key. */
	ownHead: number;
	/** The stored leaf key a pick here claims at. A self node points at its parent's key. */
	target: string;
	/** {@link scheduler.hash} of the key, computed once. */
	readonly hashed: number;
}

/**
 * The segment of the implicit child that holds a node's own jobs when the node also has child nodes. It is the
 * empty segment, which no partition may use, so the key is the node's key plus one separator. The in-memory
 * scheduler keeps every item in the same kind of queue node, so both sides compare the same siblings.
 *
 * ```text
 *  org:a ──┬── ""        ← jobs whose partition is exactly org:a
 *          └── p:x       ← jobs of org:a/p:x
 * ```
 */
export const self = '';

function build(leaves: readonly LeafType[]): TreeNode {
	const make = (key: string, depth: number): TreeNode => ({
		key,
		depth,
		children: new Map(),
		ready: 0,
		head: Infinity,
		own: 0,
		ownHead: Infinity,
		target: key,
		hashed: scheduler.hash(key),
	});
	const root = make('', 0);
	for (const { leaf, ready, head } of leaves) {
		if (ready <= 0) continue;
		const oldest = head ?? Infinity;
		root.ready += ready;
		root.head = Math.min(root.head, oldest);
		let node = root;
		for (const key of partition.prefixes(leaf)) {
			let child = node.children.get(key);
			if (child === undefined) {
				child = make(key, node.depth + 1);
				node.children.set(key, child);
			}
			child.ready += ready;
			child.head = Math.min(child.head, oldest);
			node = child;
		}
		node.own += ready;
		node.ownHead = Math.min(node.ownHead, oldest);
	}
	// A node with its own jobs and child nodes gets an implicit child for its own jobs, so they compete as a sibling.
	const split = (node: TreeNode) => {
		const children = [...node.children.values()];
		for (const child of children) split(child);
		if (node.own > 0 && children.length > 0) {
			const key = node.key + partition.separator + self;
			node.children.set(key, {
				...make(key, node.depth + 1),
				ready: node.own,
				head: node.ownHead,
				own: node.own,
				ownHead: node.ownHead,
				target: node.key,
			});
		}
	};
	split(root);
	return root;
}

/**
 * Whether `a` goes before `b` under a parent whose vtime is `floor`: the lower effective pass, then the older head
 * job, then the lower {@link scheduler.hash} of the key, then key order as a last resort. The in-memory scheduler
 * uses the same order.
 */
function before(a: TreeNode, b: TreeNode, floor: number, pass: (key: string) => number): number {
	const pa = Math.max(pass(a.key), floor), pb = Math.max(pass(b.key), floor);
	if (pa !== pb) return pa - pb;
	if (a.head !== b.head) return a.head < b.head ? -1 : 1;
	if (a.hashed !== b.hashed) return a.hashed - b.hashed;
	return compare(a.key, b.key);
}

/**
 * The leaves to try, best first. The first entry is the fair pick. Later entries are the picks that follow if each
 * earlier one were claimed, so a host whose first leaf is locked by other hosts tries the next fair leaf instead of
 * the oldest job anywhere. At most `limit` distinct leaves are returned.
 *
 * The walk backs up. When it enters a node whose ready children are all held back (paused, at `max_active`), it
 * returns to the parent and tries the next child in fair order, so one blocked subtree never stops the others:
 *
 * ```text
 *  band:3 ──┬── org:a (lowest pass) ── p:x  paused      1. enter org:a, find no open child
 *           └── org:b ── ready                          2. back up, enter org:b, pick it
 * ```
 */
export function order(
	leaves: readonly LeafType[],
	rows: SavedType,
	limit: number,
	running: ReadonlyMap<string, number> = new Map(),
): string[] {
	return [...picks(leaves, rows, limit, running)];
}

/**
 * The same leaves as {@link order}, produced one at a time. A claim usually takes the first leaf, so it computes the
 * later picks only when it needs them: one walk of the tree instead of `limit`.
 */
export function* picks(
	leaves: readonly LeafType[],
	rows: SavedType,
	limit: number,
	running: ReadonlyMap<string, number> = new Map(),
): Generator<string, void, undefined> {
	const tree = build(leaves);
	const saved = byPath(rows);
	const active = new Map(running);
	const eligible = (key: string) => {
		const row = saved.get(key);
		if (row?.paused) return false;
		return row?.max_active == null || (active.get(key) ?? 0) < row.max_active;
	};
	const passes = new Map<string, number>();
	const vtimes = new Map<string, number>();
	const pass = (key: string) => passes.get(key) ?? saved.get(key)?.pass ?? 0;
	const vtime = (key: string) => vtimes.get(key) ?? saved.get(key)?.vtime ?? 0;
	const weight = (key: string) => saved.get(key)?.weight ?? partition.weightOf(key);
	/** The path from below `node` to a leaf, or undefined when no leaf under it may be picked now. */
	const descend = (node: TreeNode): TreeNode[] | undefined => {
		if (node.children.size === 0) return [];
		const floor = vtime(node.key);
		const open = [...node.children.values()].filter((child) => child.ready > 0 && eligible(child.key));
		// Most picks take the first child, so find the best one in a single scan and sort only when backing up.
		let best: TreeNode | undefined;
		for (const child of open) if (best === undefined || before(child, best, floor, pass) < 0) best = child;
		if (best === undefined) return undefined;
		const first = descend(best);
		if (first !== undefined) return [best, ...first];
		for (const child of open.filter((item) => item !== best).sort((a, b) => before(a, b, floor, pass))) {
			const rest = descend(child);
			if (rest !== undefined) return [child, ...rest];
		}
		return undefined;
	};
	const result = new Set<string>();
	// Each pick simulates one claim, so the order follows the stride rule across picks.
	for (let count = 0; count < limit * 4 && result.size < limit && tree.ready > 0; count++) {
		const path = descend(tree);
		if (path === undefined || path.length === 0) break;
		const target = path.at(-1)!.target;
		if (!result.has(target)) {
			result.add(target);
			yield target;
		}
		// Simulate the claim: one job leaves the backlog and each node on the path is charged.
		tree.ready -= 1;
		let parent = tree;
		for (const step of path) {
			step.ready -= 1;
			const start = Math.max(pass(step.key), vtime(parent.key));
			passes.set(step.key, start + stride(1, weight(step.key)));
			vtimes.set(parent.key, start);
			active.set(step.key, (active.get(step.key) ?? 0) + 1);
			parent = step;
		}
	}
}

/**
 * Whether each node on one path chooses between two or more backlogged children, root first. This is the part of
 * {@link build} a charge needs, found in one pass over the leaves without building the whole tree: each level keeps
 * only the distinct child keys under the path node. When the last node has its own jobs and child nodes, its implicit
 * {@link self} child is one more level, with no children of its own:
 *
 * ```text
 *  keys     ''        org:a         org:a/p:x
 *  child    org:a     p:x, p:y      (none)
 *           org:b
 *  result   true      true          false
 * ```
 */
function contests(leaves: readonly LeafType[], keys: readonly string[]): boolean[] {
	const children = keys.map(() => new Set<string>());
	const own = keys.map(() => false);
	for (const { leaf, ready } of leaves) {
		if (ready <= 0) continue;
		const prefixes = partition.prefixes(leaf);
		for (let index = 0; index < keys.length; index++) {
			// Under keys[index]: the root holds every leaf; a deeper node holds the leaves whose prefix at its depth is it.
			if (index > 0 && prefixes[index - 1] !== keys[index]) break;
			if (prefixes.length > index) children[index]!.add(prefixes[index]!);
			else own[index] = true;
		}
	}
	// A node with its own jobs and child nodes has the implicit child too, as build() adds it.
	const counts = keys.map((_, index) => children[index]!.size + (own[index] && children[index]!.size > 0 ? 1 : 0));
	const result = counts.map((count) => count > 1);
	const last = keys.length - 1;
	if (own[last] && children[last]!.size > 0) result.push(false);
	return result;
}

/**
 * The row updates for one claim of `cost` at `leaf`, root first, so concurrent claims lock rows in the same order.
 * `leaves` and `rows` are the snapshot the pick used. When the leaf also has child nodes in the snapshot, its own
 * jobs sit in the implicit {@link self} child, and that child is charged too.
 *
 * A level is charged only where the parent had two or more backlogged children. An uncontested node's pass never
 * changes a choice, so skipping it keeps single-tenant claims free of shared row writes. Contested levels still
 * write, and their rows are the only shared state hosts wait on.
 */
export function charges(
	leaves: readonly LeafType[],
	rows: SavedType,
	leaf: string,
	cost = 1,
): readonly ChargeType[] {
	const saved = byPath(rows);
	const pass = (key: string) => saved.get(key)?.pass ?? 0;
	const keys = ['', ...partition.prefixes(leaf)];
	const contested = contests(leaves, keys);
	if (contested.length > keys.length) keys.push(leaf + partition.separator + self);
	const starts = keys.map((key, index) =>
		index === 0 ? 0 : Math.max(pass(key), saved.get(keys[index - 1]!)?.vtime ?? 0)
	);
	const result: ChargeType[] = [];
	for (const [index, key] of keys.entries()) {
		// Charge this node when its parent chooses between children; move its vtime when it chooses itself.
		const charged = index > 0 && contested[index - 1]!;
		const moved = index < keys.length - 1 && contested[index]!;
		if (!charged && !moved) continue;
		result.push({
			path: key,
			depth: index,
			start: starts[index]!,
			delta: charged ? stride(cost, saved.get(key)?.weight ?? partition.weightOf(key)) : 0,
			vtime: moved ? starts[index + 1]! : 0,
		});
	}
	return result;
}

/**
 * The signed cost correction of one settled attempt, as the in-memory scheduler computes it at settle. A claim charged
 * `charged` in plain jobs. The attempt held `heldMs`; its definition's attempts held `averageMs` on average before
 * this one. The cost it should have paid is `charged * held / average`, and the correction is the difference, bounded
 * so one settle can refund at most all but one job of the charge and add at most 8 times the charge. Times below
 * `floorMs` count as `floorMs`:
 *
 * ```text
 * floor 0     charged 1, average 100 ms, held  20 ms   actual 0.2   correction  0   (bound: never below 1 - charged)
 * floor 0     charged 4, average 100 ms, held  20 ms   actual 0.8   correction -3
 * floor 0     charged 1, average 100 ms, held 400 ms   actual 4     correction  3
 * floor 0     charged 1, average 100 ms, held  60 s    actual 600   correction  8   (bound: 8 * charged)
 * floor 100   charged 1, average   3 ms, held  40 ms   actual 1     correction  0   (both count as 100 ms)
 * ```
 *
 * No average yet (the first settle of a definition) or no saved charge means no correction.
 */
export function correction(
	charged: number | null,
	heldMs: number,
	averageMs: number | undefined,
	floorMs = 0,
): number {
	if (charged === null || charged <= 0 || averageMs === undefined) return 0;
	const expected = Math.max(averageMs, floorMs);
	if (!(expected > 0)) return 0;
	const actual = charged * Math.max(heldMs, floorMs, 0) / expected;
	return Math.min(8 * charged, Math.max(1 - charged, Math.round(actual - charged)));
}

/** Settings of the held-time correction at settle, as the `settle` option of `open` takes them. */
export interface SettleOptions {
	/** Correct claim charges at settle. Defaults to true. */
	readonly correct?: boolean;
	/** Held and expected times below this count as this, in milliseconds, 0 to 60 000. Defaults to 100. */
	readonly floorMs?: number;
}

/** Validated {@link SettleOptions}. */
export interface SettleType {
	readonly correct: boolean;
	readonly floorMs: number;
}

/** The default floor of the settle correction, in milliseconds. */
export const defaultFloorMs = 100;

/** Validate settle options and fill their defaults. */
export function settling(options: SettleOptions = {}): SettleType {
	const floorMs = options.floorMs ?? defaultFloorMs;
	if (!Number.isFinite(floorMs) || floorMs < 0 || floorMs > 60_000) {
		throw new RangeError('The settle floor must be 0 to 60000 milliseconds.');
	}
	return Object.freeze({ correct: options.correct ?? true, floorMs });
}

/**
 * The nodes a settled job at `leaf` corrects: every node below the root on its path, and the implicit {@link self}
 * child of the leaf, each with the weight the node has when its row saves none.
 */
export function path(leaf: string): readonly { readonly path: string; readonly weight: number }[] {
	const keys = [...partition.prefixes(leaf), leaf + partition.separator + self];
	return keys.map((key) => ({ path: key, weight: partition.weightOf(key) }));
}

/** The oldest-first sweep settings of a namespace. */
export interface SweepType {
	/** 1 claim in this many may sweep; 0 turns the sweep off. */
	readonly every: number;
	/** A sweep claim takes the oldest ready job only when it waited longer than this, in milliseconds. */
	readonly ageMs: number;
}

/** The sweep settings of a namespace without a saved row. */
export const defaultSweep: SweepType = Object.freeze({ every: 16, ageMs: 60_000 });

/** Validate sweep settings: `every` is 0 (off) or 2 to 1024, `ageMs` is 0 to one day. */
export function sweeping(value: Partial<SweepType>): SweepType {
	const every = value.every ?? defaultSweep.every;
	const ageMs = value.ageMs ?? defaultSweep.ageMs;
	if (!Number.isInteger(every) || every === 1 || every < 0 || every > 1024) {
		throw new RangeError('The sweep takes 1 claim in 2 to 1024, or 0 to turn it off.');
	}
	if (!Number.isInteger(ageMs) || ageMs < 0 || ageMs > 86_400_000) {
		throw new RangeError('The sweep age limit is 0 to 86400000 milliseconds.');
	}
	return Object.freeze({ every, ageMs });
}

/**
 * The leaf a sweep claim tries first: the backlogged leaf whose oldest ready job became available first, when that
 * job has waited longer than `ageMs` at `now` (ms since the epoch). Undefined when nothing waited that long, so a
 * young backlog keeps its fair order. A head is a lower bound, so a stale one can only make the sweep fire early; the
 * claim then finds the leaf's true oldest job, and the fair pick still charges the leaf's path.
 *
 * ```text
 *  every 16, ageMs 60 s       claim 16 of this host: org:b head 75 s ago, org:a head 2 s ago  -> sweep takes org:b
 *                             claim 32: oldest head 20 s ago                                -> fair pick, no sweep
 * ```
 *
 * A leaf that every fair pick skips therefore starts its oldest job within about `ageMs + every / R` seconds at a
 * claim rate of `R` per second.
 */
export function swept(backlog: readonly LeafType[], now: number, sweep: SweepType): string | undefined {
	let oldest: LeafType | undefined;
	for (const item of backlog) {
		if (item.head === undefined || !Number.isFinite(item.head)) continue;
		if (oldest === undefined || item.head < oldest.head!) oldest = item;
	}
	return oldest !== undefined && oldest.head! <= now - sweep.ageMs ? oldest.leaf : undefined;
}

/** Every node key above the given leaves, and the root, for one batched read of their rows. */
export function nodes(leaves: readonly LeafType[]): readonly string[] {
	const keys = new Set<string>();
	// Keys that are a proper prefix of some leaf: inner nodes.
	const inner = new Set<string>();
	for (const { leaf } of leaves) {
		const path = partition.prefixes(leaf);
		for (let index = 0; index < path.length; index++) {
			keys.add(path[index]!);
			if (index < path.length - 1) inner.add(path[index]!);
		}
	}
	// A leaf that is also an inner node keeps its own jobs in the implicit {@link self} child, which has its own row.
	for (const { leaf } of leaves) if (inner.has(leaf)) keys.add(leaf + partition.separator + self);
	return ['', ...keys];
}

/** Running attempts per node, summed from running attempts per leaf. */
export function running(leaves: readonly LeafType[]): Map<string, number> {
	const result = new Map<string, number>();
	for (const { leaf, ready } of leaves) {
		for (const key of partition.prefixes(leaf)) result.set(key, (result.get(key) ?? 0) + ready);
	}
	return result;
}

/**
 * Nodes on the path to `leaf` that have a `max_active` limit, a rate or a pause, root first. The claim rechecks each
 * under its row lock, because the snapshot the pick used may be stale.
 */
export function limited(rows: SavedType, leaf: string): readonly string[] {
	const saved = byPath(rows);
	return partition.prefixes(leaf).filter((key) => {
		const row = saved.get(key);
		return row !== undefined && (row.max_active != null || row.rate_milli != null || row.paused);
	});
}

/**
 * Merge counted rows into leaves, counting jobs without a leaf at {@link defaultLeaf}. `head` is the oldest
 * available time of a row, as a `Temporal.Instant` (what the store decodes), a Date, text or ms; the oldest wins when
 * rows merge.
 */
export function backlog(
	rows: readonly {
		readonly leaf: string | null;
		readonly ready: number;
		readonly head?: { readonly epochMilliseconds: number } | Date | string | number | null;
	}[],
): LeafType[] {
	const counts = new Map<string, { ready: number; head: number }>();
	for (const row of rows) {
		const leaf = row.leaf ?? defaultLeaf;
		const head = millis(row.head);
		const known = counts.get(leaf);
		counts.set(leaf, {
			ready: (known?.ready ?? 0) + Number(row.ready),
			head: Math.min(known?.head ?? Infinity, head),
		});
	}
	return [...counts].map(([leaf, { ready, head }]) => (head === Infinity ? { leaf, ready } : { leaf, ready, head }));
}

/**
 * Leaves from backlog hint rows. A hint does not count jobs, so each leaf gets an unknown, unbounded `ready`: the pick
 * treats it as backlogged until a claim there finds no job and {@link drop}s it.
 */
export function hinted(
	rows: readonly {
		readonly leaf: string;
		readonly head?: { readonly epochMilliseconds: number } | Date | string | number | null;
	}[],
): LeafType[] {
	return backlog(rows.map((row) => ({ leaf: row.leaf, ready: Infinity, head: row.head })));
}

/** Remove a leaf from a batch's in-memory backlog after a claim found no job there. */
export function drop(backlog: LeafType[], leaf: string): void {
	const index = backlog.findIndex((item) => item.leaf === leaf);
	if (index >= 0) backlog.splice(index, 1);
}

/** Milliseconds since the epoch of a saved time, or `Infinity` when it is missing or invalid. */
function millis(value: { readonly epochMilliseconds: number } | Date | string | number | null | undefined): number {
	if (value == null) return Infinity;
	const ms = typeof value === 'object' && 'epochMilliseconds' in value
		? value.epochMilliseconds
		: new Date(value as Date | string | number).getTime();
	return Number.isFinite(ms) ? ms : Infinity;
}

/** Code-unit order, so every host breaks ties the same way whatever its locale. */
function compare(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Saved rows by path, as mutable copies a batch claim can update in memory. */
export function mutable(rows: readonly NodeType[]): Map<string, NodeType> {
	return new Map(rows.map((row) => [row.path, { ...row }]));
}

/**
 * Record one claim in the in-memory state of a batch: one job leaves the leaf's backlog, every node on its path runs
 * one more attempt, and each written charge moves the row the same way the SQL upsert does.
 */
export function claimed(
	backlog: LeafType[],
	saved: Map<string, NodeType>,
	running: Map<string, number>,
	leaf: string,
	charges: readonly ChargeType[],
): void {
	const index = backlog.findIndex((item) => item.leaf === leaf);
	if (index >= 0) {
		const ready = backlog[index]!.ready - 1;
		if (ready > 0) backlog[index] = { leaf, ready };
		else backlog.splice(index, 1);
	}
	for (const key of partition.prefixes(leaf)) running.set(key, (running.get(key) ?? 0) + 1);
	for (const charge of charges) {
		const row = saved.get(charge.path) ??
			{ path: charge.path, weight: null, pass: 0, vtime: 0, paused: false, max_active: null, rate_milli: null };
		saved.set(charge.path, {
			...row,
			pass: Math.max(row.pass + charge.delta, charge.start + charge.delta),
			vtime: Math.max(row.vtime, charge.vtime),
		});
	}
}

/**
 * Add one claim's charges to the pending charges of a batch. Deltas add up; vtime keeps the largest. `start` is set
 * so that `start + delta` is the node's pass after every claim so far, as tracked in `saved`. The saved upsert then
 * becomes `pass = greatest(pass + Σdelta, final pass)`: charges from other hosts still add, and the node never falls
 * below the pass this batch computed.
 */
export function pend(
	pending: Map<string, ChargeType>,
	saved: ReadonlyMap<string, NodeType>,
	charges: readonly ChargeType[],
): void {
	for (const charge of charges) {
		const known = pending.get(charge.path);
		const delta = (known?.delta ?? 0) + charge.delta;
		const pass = saved.get(charge.path)?.pass ?? charge.start + charge.delta;
		pending.set(charge.path, {
			path: charge.path,
			depth: charge.depth,
			start: pass - delta,
			delta,
			vtime: Math.max(known?.vtime ?? 0, charge.vtime),
		});
	}
}

/** The pending charges of a batch in write order: root first, then by key, the order every host locks rows in. */
export function flush(pending: ReadonlyMap<string, ChargeType>): ChargeType[] {
	return [...pending.values()].sort((a, b) => a.depth - b.depth || compare(a.path, b.path));
}
