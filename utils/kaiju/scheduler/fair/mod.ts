/**
 * Hierarchical fair scheduling in memory.
 *
 * A shared crawler, queue or worker pool serves many tenants. A FIFO queue lets one tenant with 10,000 items delay a
 * tenant that sends one. This scheduler shares work fairly at every level of a tree that the caller defines:
 * an organization, then its departments or profiles, then their endpoints, then single operations. A heavy
 * profile cannot starve the other profiles of its organization, and a heavy organization cannot starve other
 * organizations.
 *
 * ```text
 *                     root
 *        ┌─────────────┼──────────────┐
 *     band:1        band:3         band:5        priority bands: weights 64:16:4:2:1, or strict order
 *               ┌──────┴──────┐
 *           org:acme       org:zed               a tenant is any prefix of an item's path
 *          ┌────┴─────┐
 *   profile:eng  profile:sales
 *        │
 *   items: continue-first, then oldest first
 * ```
 *
 * Each pick enters the eligible child with the lowest virtual pass and charges the item's cost to every node on its
 * path (see `tree.ts`). A child is eligible when it has queued items in a lane the holder serves, is not paused,
 * is under its `maxActive` and its rate, and has an item whose demand fits the holder's free units and whose
 * shared constraint keys have room.
 *
 * The scheduler has no timers and does no I/O. It is the reference for the PostgreSQL claim path, which must pick
 * the same items in the same order.
 *
 * @example
 * ```ts
 * import * as fair from '@kaiju-ind/scheduler/fair';
 *
 * const scheduler = fair.create<string>({ capacity: { slot: 4 } });
 * for (let index = 0; index < 100; index++) {
 *   scheduler.add({ id: `a${index}`, path: ['org:a'], value: 'bulk' });
 * }
 * scheduler.add({ id: 'b0', path: ['org:b'], value: 'urgent' });
 * const leases = scheduler.take({ free: { slot: 2 } }, 2);
 * console.log(leases.map((lease) => lease.item.id)); // one item of each org, not two of org:a
 * ```
 *
 * @module
 */
import * as cost from './cost.ts';
import * as gcra from './gcra.ts';
import * as tree from './tree.ts';
import { FairPathError, find, validate, validatePath } from './validate.ts';
import type { Entry, NodeState } from './tree.ts';
import type {
	BandType,
	BlockType,
	ConstraintPolicyType,
	ExplainType,
	FairNodeType,
	FairOptionsType,
	FairType,
	HolderType,
	ItemType,
	LeaseType,
	NodePolicyType,
} from './types.ts';

const weighted = [64, 16, 4, 2, 1] as const;
const defaultWeight = 1000;

/** Create an in-memory hierarchical fair scheduler. */
export function create<Value>(options: FairOptionsType): FairType<Value> {
	const clock = options.clock ?? (() => performance.now());
	const strict = options.bands === 'strict';
	const bandWeights = Array.isArray(options.bands) ? options.bands : weighted;
	const promoteAfter = options.promoteAfterMs ?? 30_000;
	const root = tree.root<Value>();
	const policies = new Map<string, NodePolicyType>();
	const limits = new Map<string, ConstraintPolicyType>();
	const constraints = new Map<string, { active: number; tat?: number }>();
	const queued = new Map<string, Entry<Value>>();
	const leased = new Map<string, { entry: Entry<Value>; lease: LeaseType<Value> }>();
	const expected = new Map<string, number>();
	let promoted = clock();

	const policyOf = (node: NodeState<Value>): NodePolicyType | undefined =>
		node.segment === '' || node.parent === root ? undefined : policies.get(JSON.stringify(node.path.slice(1)));
	const weightOf = (node: NodeState<Value>): number => {
		if (node.parent === root) return bandWeights[Number(node.segment.slice(5)) - 1]! * defaultWeight;
		return policyOf(node)?.weight ?? defaultWeight;
	};

	/** The first reason a node is held back for this holder, or undefined when it may be entered. */
	function block(node: NodeState<Value>, holder: HolderType | undefined, now: number): BlockType | undefined {
		if (node.queued === 0) return 'empty';
		if (holder?.lanes !== undefined) {
			let served = node.lanes.get('') ?? 0;
			for (const lane of holder.lanes) served += node.lanes.get(lane) ?? 0;
			if (served === 0) return 'lane';
		}
		const policy = policyOf(node);
		if (policy?.paused === true) return 'paused';
		if (policy?.maxActive !== undefined && node.active >= policy.maxActive) return 'concurrency';
		if (policy?.rate !== undefined && !gcra.allowed(policy.rate, node.tat, now)) return 'rate';
		return undefined;
	}

	/** Whether a shared key has no room now. */
	function closed(key: string, now: number): boolean {
		const policy = limits.get(key);
		if (policy === undefined) return false;
		const state = constraints.get(key);
		return policy.paused === true ||
			(policy.maxActive !== undefined && (state?.active ?? 0) >= policy.maxActive) ||
			(policy.rate !== undefined && !gcra.allowed(policy.rate, state?.tat, now));
	}

	/** The first constraint key of an item that has no room now. */
	function full(item: ItemType<Value>, now: number): string | undefined {
		return item.constraints?.find((key) => closed(key, now));
	}

	function servable(entry: Entry<Value>, holder: HolderType, free: Record<string, number>, now: number): boolean {
		const lane = entry.item.lane;
		if (lane !== undefined && holder.lanes !== undefined && !holder.lanes.includes(lane)) return false;
		return cost.fits(entry.item.demand ?? cost.unit, free) && full(entry.item, now) === undefined;
	}

	/** One pick: descend by lowest effective pass, skipping exhausted subtrees, and return a servable entry. */
	function pick(holder: HolderType, free: Record<string, number>, now: number, exhausted: Set<NodeState<Value>>) {
		const heads = new Map<NodeState<Value>, number>();
		for (;;) {
			let node = root;
			let found: Entry<Value> | undefined;
			while (node.segment !== '') {
				let best: NodeState<Value> | undefined;
				for (const child of node.children.values()) {
					if (exhausted.has(child) || block(child, holder, now) !== undefined) continue;
					if (best === undefined || before(child, best, node, heads)) best = child;
				}
				if (best === undefined) break;
				node = best;
			}
			if (node.segment === '') {
				const queue = node.next.find((entry) => servable(entry, holder, free, now)) ??
					node.first.find((entry) => servable(entry, holder, free, now));
				found = queue;
			}
			if (found !== undefined) return found;
			if (node === root) return undefined;
			exhausted.add(node);
		}
	}

	/**
	 * Strict bands compare band numbers first. Otherwise the lower effective pass wins; equal passes go to the node
	 * whose oldest queued item waited longest, then to the lower {@link tree.hash} of its stored key. Key order is
	 * only the last resort, so no tenant wins ties just because its name sorts early.
	 */
	function before(
		a: NodeState<Value>,
		b: NodeState<Value>,
		parent: NodeState<Value>,
		heads: Map<NodeState<Value>, number>,
	): boolean {
		if (strict && parent === root) return a.segment < b.segment;
		const pa = Math.max(a.pass, parent.vtime);
		const pb = Math.max(b.pass, parent.vtime);
		if (pa !== pb) return pa < pb;
		const ha = head(a, heads), hb = head(b, heads);
		if (ha !== hb) return ha < hb;
		if (a.hashed !== b.hashed) return a.hashed < b.hashed;
		return a.key < b.key;
	}

	/** When the oldest queued item under a node was queued; `Infinity` when none is. Memoized for one pick. */
	function head(node: NodeState<Value>, heads: Map<NodeState<Value>, number>): number {
		const known = heads.get(node);
		if (known !== undefined) return known;
		let oldest = Infinity;
		if (node.segment === '' && node.parent !== undefined) {
			for (const entry of node.next) oldest = Math.min(oldest, entry.since);
			for (const entry of node.first) oldest = Math.min(oldest, entry.since);
		} else {
			for (const child of node.children.values()) if (child.queued > 0) oldest = Math.min(oldest, head(child, heads));
		}
		heads.set(node, oldest);
		return oldest;
	}

	function enqueue(entry: Entry<Value>): void {
		const node = tree.at(root, [`band:${entry.band}`, ...entry.item.path, '']);
		entry.node = node;
		(entry.item.class === 'continue' ? node.next : node.first).push(entry);
		tree.count(node, entry.item.lane ?? '', 1);
	}

	function dequeue(entry: Entry<Value>): void {
		const list = entry.item.class === 'continue' ? entry.node.next : entry.node.first;
		list.splice(list.indexOf(entry), 1);
		tree.count(entry.node, entry.item.lane ?? '', -1);
	}

	/** Strict bands: move items that waited longer than `promoteAfterMs` one band up. */
	function promote(now: number): void {
		if (!strict || now - promoted < promoteAfter / 4) return;
		promoted = now;
		for (const entry of [...queued.values()]) {
			if (entry.band > 1 && now - entry.since >= promoteAfter) {
				dequeue(entry);
				entry.band -= 1;
				entry.since = now;
				enqueue(entry);
			}
		}
	}

	function snapshotNode(node: NodeState<Value>, now: number): FairNodeType {
		const blocked = block(node, undefined, now);
		return {
			path: node.path,
			weight: weightOf(node),
			pass: node.pass,
			active: node.active,
			queued: node.queued,
			...(blocked === undefined || blocked === 'empty' ? {} : { blocked }),
			children: [...node.children.values()].filter((child) => child.segment !== '').map((child) =>
				snapshotNode(child, now)
			),
		};
	}

	return {
		add(item) {
			validate(item);
			if (queued.has(item.id) || leased.has(item.id)) throw new FairPathError(`Item ${item.id} is already present.`);
			const entry = { item, band: item.band ?? 3, since: clock() } as Entry<Value>;
			enqueue(entry);
			queued.set(item.id, entry);
		},
		take(holder, limit) {
			if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('limit must be a non-negative integer.');
			const now = clock();
			promote(now);
			const free: Record<string, number> = { ...holder.free };
			const exhausted = new Set<NodeState<Value>>();
			const leases: LeaseType<Value>[] = [];
			while (leases.length < limit) {
				const entry = pick(holder, free, now, exhausted);
				if (entry === undefined) break;
				const demand = entry.item.demand ?? cost.unit;
				const charged = cost.of(demand, options.capacity);
				dequeue(entry);
				queued.delete(entry.item.id);
				tree.charge(entry.node, charged, weightOf);
				for (let node: NodeState<Value> | undefined = entry.node; node !== undefined; node = node.parent) {
					const rate = policyOf(node)?.rate;
					if (rate !== undefined) node.tat = gcra.advance(rate, node.tat, now);
				}
				for (const key of entry.item.constraints ?? []) {
					const state = constraints.get(key) ?? { active: 0 };
					state.active += 1;
					const rate = limits.get(key)?.rate;
					if (rate !== undefined) state.tat = gcra.advance(rate, state.tat, now);
					constraints.set(key, state);
				}
				cost.reserve(demand, free);
				const lease = Object.freeze({ item: entry.item, charged, leasedAt: now });
				leased.set(entry.item.id, { entry, lease });
				leases.push(lease);
			}
			return Object.freeze(leases);
		},
		settle(lease, heldMs) {
			const found = leased.get(lease.item.id);
			if (found === undefined || found.lease !== lease) return;
			leased.delete(lease.item.id);
			const lane = lease.item.lane ?? '';
			const average = expected.get(lane);
			const held = Math.max(0, heldMs);
			// The first settle of a lane sets its expected time, so it needs no correction.
			const actual = average === undefined || average <= 0 ? lease.charged : lease.charged * held / average;
			const correction = Math.min(8 * lease.charged, Math.max(1 - lease.charged, Math.round(actual - lease.charged)));
			expected.set(lane, average === undefined ? held : average * 0.8 + held * 0.2);
			tree.release(found.entry.node, correction, weightOf);
			for (const key of lease.item.constraints ?? []) {
				const state = constraints.get(key);
				if (state !== undefined) state.active = Math.max(0, state.active - 1);
			}
		},
		remove(id) {
			const entry = queued.get(id);
			if (entry === undefined) return false;
			dequeue(entry);
			queued.delete(id);
			return true;
		},
		configure(path, policy) {
			validatePath(path);
			if (policy?.rate !== undefined) gcra.assert(policy.rate);
			if (policy?.weight !== undefined && !(policy.weight >= 1 && Number.isSafeInteger(policy.weight))) {
				throw new RangeError('weight must be an integer of at least 1 (milli-units).');
			}
			if (policy === undefined) policies.delete(JSON.stringify(path));
			else policies.set(JSON.stringify(path), Object.freeze({ ...policy }));
		},
		configureConstraint(key, policy) {
			if (policy?.rate !== undefined) gcra.assert(policy.rate);
			if (policy === undefined) limits.delete(key);
			else limits.set(key, Object.freeze({ ...policy }));
		},
		snapshot(prefix = []) {
			const now = clock();
			const start = prefix.length === 0 ? root : find(root, prefix);
			const nodes = start === undefined
				? []
				: prefix.length === 0
				? [...root.children.values()].map((child) => snapshotNode(child, now))
				: [snapshotNode(start, now)];
			const keys: Record<string, { active: number; blocked?: BlockType }> = {};
			for (const [key, state] of constraints) keys[key] = { active: state.active };
			for (const key of limits.keys()) {
				const active = constraints.get(key)?.active ?? 0;
				keys[key] = closed(key, now) ? { active, blocked: `constraint:${key}` } : { active };
			}
			return { nodes, constraints: keys };
		},
		explain(id): ExplainType {
			const lease = leased.get(id);
			if (lease !== undefined) return { state: 'leased', since: lease.lease.leasedAt };
			const entry = queued.get(id);
			if (entry === undefined) return { state: 'unknown' };
			const now = clock();
			const chain: NodeState<Value>[] = [];
			for (let node: NodeState<Value> | undefined = entry.node.parent; node !== root; node = node!.parent) {
				chain.unshift(node!);
			}
			for (const node of chain) {
				const blocked = block(node, undefined, now);
				if (blocked !== undefined && blocked !== 'empty') {
					return { state: 'queued', band: entry.band as BandType, blocked, at: node.path };
				}
			}
			const key = full(entry.item, now);
			return key === undefined
				? { state: 'queued', band: entry.band as BandType }
				: { state: 'queued', band: entry.band as BandType, blocked: `constraint:${key}` };
		},
		get size() {
			return { queued: queued.size, leased: leased.size };
		},
	};
}

export { FairPathError };
export * as cost from './cost.ts';
export { hash } from './tree.ts';

export type {
	BandType,
	BlockType,
	ConstraintPolicyType,
	ExplainType,
	FairNodeType,
	FairOptionsType,
	FairSnapshotType,
	FairType,
	HolderType,
	ItemType,
	LeaseType,
	NodePolicyType,
	PathType,
	RateType,
} from './types.ts';
