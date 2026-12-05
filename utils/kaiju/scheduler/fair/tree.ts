/**
 * The tree behind the fair scheduler.
 *
 * Every queued item lives at a path: its band, then its partition segments. Each node keeps a virtual **pass**.
 * A pick walks from the root and always enters the eligible child with the lowest pass. Taking work adds a stride of
 * `scale * cost / weight` to every node on the item's path, so a node with twice the weight advances half as fast
 * and is picked twice as often.
 *
 * ```text
 *  root ── band:3 ──┬── org:acme (pass 40) ──┬── profile:eng (pass 12) ── · queue
 *                   │                        └── profile:sales (pass 9) ── · queue   ← next pick
 *                   └── org:zed (pass 31)    ← lower than acme, so zed's subtree is entered first
 * ```
 *
 * Items are held in a queue node with the empty segment `''`, a segment callers cannot use. Items at a path and
 * items deeper under it then compete as siblings, with the same rules.
 *
 * A node that was idle starts at its parent's virtual time instead of its old pass. Idle time therefore earns no
 * credit that a tenant could spend later in one long burst.
 *
 * @module
 */
import type { ItemType } from './types.ts';

/** Multiplier that keeps strides integers for weights down to 1/1000. */
export const scale = 2 ** 20;

/** One node of the tree. Mutable state, owned by one scheduler. */
export interface NodeState<Value> {
	/** Last segment; `''` for a queue node. */
	readonly segment: string;
	/** Full path from the root, including the band segment. */
	readonly path: readonly string[];
	/** The path as JSON. The last tie-break, after head age and {@link hash}. */
	readonly key: string;
	/** {@link hash} of the stored key, computed once. Ties between equal passes and head ages break by it. */
	readonly hashed: number;
	/** Parent node; undefined for the root. */
	readonly parent: NodeState<Value> | undefined;
	/** Child nodes by segment. */
	readonly children: Map<string, NodeState<Value>>;
	/** Virtual pass of this node. */
	pass: number;
	/** Virtual time of this node's children: the start pass of the last child picked. */
	vtime: number;
	/** Leased items under this node. */
	active: number;
	/** Queued items under this node. */
	queued: number;
	/** Queued items under this node per lane. The lane `''` holds items any holder can run. */
	readonly lanes: Map<string, number>;
	/** GCRA state when the node has a rate. */
	tat?: number;
	/** Queue node only: items of work that already started, taken first. */
	readonly next: Entry<Value>[];
	/** Queue node only: first items of new work. */
	readonly first: Entry<Value>[];
}

/** One queued or leased item with its bookkeeping. */
export interface Entry<Value> {
	/** The caller's item. */
	readonly item: ItemType<Value>;
	/** Current band; promotion can lower it. */
	band: number;
	/** Queue node that holds the item while it is queued. */
	node: NodeState<Value>;
	/** When the item was queued or last promoted. */
	since: number;
}

/** Create the root node. */
export function root<Value>(): NodeState<Value> {
	return node<Value>(undefined, 'root');
}

/** Find or create the node at `segments` under `from`. */
export function at<Value>(from: NodeState<Value>, segments: readonly string[]): NodeState<Value> {
	let current = from;
	for (const segment of segments) {
		let child = current.children.get(segment);
		if (child === undefined) {
			child = node(current, segment);
			current.children.set(segment, child);
		}
		current = child;
	}
	return current;
}

/** Add `count` queued items of one lane to a node and all its ancestors. */
export function count<Value>(leaf: NodeState<Value>, lane: string, count: number): void {
	for (let current: NodeState<Value> | undefined = leaf; current !== undefined; current = current.parent) {
		current.queued += count;
		current.lanes.set(lane, (current.lanes.get(lane) ?? 0) + count);
	}
}

/**
 * Charge one pick of `cost` to every node from the queue node up to the root's children. `weight` returns each
 * node's weight in milli-units.
 */
export function charge<Value>(leaf: NodeState<Value>, cost: number, weight: (node: NodeState<Value>) => number): void {
	for (let current = leaf; current.parent !== undefined; current = current.parent) {
		const start = Math.max(current.pass, current.parent.vtime);
		current.pass = start + stride(cost, weight(current));
		current.parent.vtime = start;
		current.active += 1;
	}
	// The root counts active work too, so snapshot totals stay exact.
	let top = leaf;
	while (top.parent !== undefined) top = top.parent;
	top.active += 1;
}

/** Undo the active count of a lease and move each pass by a signed cost correction. */
export function release<Value>(
	leaf: NodeState<Value>,
	correction: number,
	weight: (node: NodeState<Value>) => number,
): void {
	let current: NodeState<Value> | undefined = leaf;
	for (; current !== undefined && current.parent !== undefined; current = current.parent) {
		current.pass = Math.max(0, current.pass + stride(correction, weight(current)));
		current.active -= 1;
	}
	if (current !== undefined) current.active -= 1;
}

/** Stride of one charge: `scale * cost / weight`, rounded toward zero. */
export function stride(cost: number, weight: number): number {
	return Math.trunc(scale * cost / weight);
}

function node<Value>(parent: NodeState<Value> | undefined, segment: string): NodeState<Value> {
	const path = parent === undefined ? [] : [...parent.path, segment];
	return {
		segment,
		path,
		key: JSON.stringify(path),
		hashed: hash(path.join('\u001f')),
		parent,
		children: new Map(),
		pass: parent?.vtime ?? 0,
		vtime: 0,
		active: 0,
		queued: 0,
		lanes: new Map(),
		next: [],
		first: [],
	};
}

/**
 * A stable 32-bit hash of a stored node key (segments joined by U+001F), FNV-1a over UTF-16 code units.
 *
 * Ties between equal passes and equal head ages break by this hash, not by key order. Key order would always favour
 * keys that sort early, such as `org:a` over `org:z`. The PostgreSQL store uses the same function on the same keys,
 * so both pick in the same order on every host.
 *
 * @example
 * ```ts
 * import { hash } from '@kaiju-ind/scheduler/fair';
 * hash('band:3\u001forg:a'); // same number on every host and runtime
 * ```
 */
export function hash(key: string): number {
	let value = 0x811c9dc5;
	for (let index = 0; index < key.length; index++) {
		value ^= key.charCodeAt(index);
		value = Math.imul(value, 0x01000193) >>> 0;
	}
	return value;
}

/** The stored key of a node: its path joined by U+001F. A queue node ends with an empty segment. */
export function stored<Value>(node: NodeState<Value>): string {
	return node.path.join('\u001f');
}
