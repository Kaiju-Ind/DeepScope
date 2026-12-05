/** Public types of `@kaiju-ind/scheduler/fair`. This entry starts no work. @module */

/** A partition path of opaque segments, root first, such as `['org:acme', 'profile:eng', 'endpoint:fast']`. */
export type PathType = readonly string[];

/** Priority band: 1 runs first, 5 runs last. */
export type BandType = 1 | 2 | 3 | 4 | 5;

/** Weight and limits of one node of the tree. */
export interface NodePolicyType {
	/** Share weight in milli-units: 1000 is 1.0, 3000 gets three times the share of a sibling at 1000. */
	readonly weight?: number;
	/** Largest number of leased items under this node at once. */
	readonly maxActive?: number;
	/** Largest start rate under this node, with a burst. */
	readonly rate?: RateType;
	/** Stop new leases under this node. Leased items keep running. */
	readonly paused?: boolean;
}

/** A rate limit: `perSecond` starts on average, at most `burst` at once. */
export interface RateType {
	/** Average starts per second. */
	readonly perSecond: number;
	/** Starts allowed at once after an idle period. At least 1. */
	readonly burst: number;
}

/** Limits of a shared key that is not part of the tree, such as one target host or one proxy pool. */
export type ConstraintPolicyType = Omit<NodePolicyType, 'weight'>;

/** One unit of work offered to the scheduler. */
export interface ItemType<Value> {
	/** Unique id of the item while it is queued or leased. */
	readonly id: string;
	/** Partition path, 1 to 6 segments, each 1 to 128 characters. */
	readonly path: PathType;
	/** Priority band. Default 3. */
	readonly band?: BandType;
	/** What kind of holder can run it, such as `acquire/chromium`. Absent: any holder. */
	readonly lane?: string;
	/** `continue` items (work of something already started) go before `start` items. Default `start`. */
	readonly class?: 'start' | 'continue';
	/** Units held while it runs, per dimension, such as `{ slot: 1, tab: 1 }`. Default `{ slot: 1 }`. */
	readonly demand?: Readonly<Record<string, number>>;
	/** Shared limit keys, at most 4, such as `host:example.com`. */
	readonly constraints?: readonly string[];
	/** The caller's payload. The scheduler never reads it. */
	readonly value: Value;
}

/** Who asks for work, and what it has free. */
export interface HolderType {
	/** Lanes this holder serves. Absent: every lane. */
	readonly lanes?: readonly string[];
	/** Free units per dimension. A dimension the holder does not list is treated as unlimited. */
	readonly free: Readonly<Record<string, number>>;
}

/** A leased item. Pass it back to `settle()` when the work ends. */
export interface LeaseType<Value> {
	/** The item. */
	readonly item: ItemType<Value>;
	/** Cost charged when the item was leased, in cost units (1000 is one whole share of capacity). */
	readonly charged: number;
	/** Clock time when the item was leased, in milliseconds. */
	readonly leasedAt: number;
}

/** Options of `create()`. */
export interface FairOptionsType {
	/**
	 * How bands share work. `weighted` (default) uses weights 64:16:4:2:1, so band 5 still gets a share.
	 * `strict` runs a lower band only when every higher band is empty, and promotes items that waited too long.
	 * A tuple sets custom weights.
	 */
	readonly bands?: 'weighted' | 'strict' | readonly [number, number, number, number, number];
	/** Strict bands only: an item that waited this long moves one band up, once per period. Default 30,000 ms. */
	readonly promoteAfterMs?: number;
	/** Total capacity per dimension. The dispatch cost of an item is its largest share of one dimension. */
	readonly capacity: Readonly<Record<string, number>>;
	/** Clock in milliseconds. Default `performance.now()`. */
	readonly clock?: () => number;
}

/** Why a node or an item is not taken now. */
export type BlockType = 'paused' | 'concurrency' | 'rate' | `constraint:${string}` | 'capacity' | 'lane' | 'empty';

/** One node of `snapshot()`. */
export interface FairNodeType {
	/** Path from the root, including the band segment. */
	readonly path: PathType;
	/** Share weight in milli-units. */
	readonly weight: number;
	/** Virtual pass: lower is next. */
	readonly pass: number;
	/** Leased items under this node. */
	readonly active: number;
	/** Queued items under this node. */
	readonly queued: number;
	/** Why this node is held back now, if it is. */
	readonly blocked?: BlockType;
	/** Child nodes. */
	readonly children: readonly FairNodeType[];
}

/** Result of `snapshot()`. */
export interface FairSnapshotType {
	/** Nodes under the requested prefix. */
	readonly nodes: readonly FairNodeType[];
	/** Shared constraint keys and their active counts. */
	readonly constraints: Readonly<Record<string, { readonly active: number; readonly blocked?: BlockType }>>;
}

/** Result of `explain()`. */
export type ExplainType =
	| { readonly state: 'unknown' }
	| { readonly state: 'leased'; readonly since: number }
	| { readonly state: 'queued'; readonly band: BandType; readonly blocked?: BlockType; readonly at?: PathType };

/** An in-memory hierarchical fair scheduler. */
export interface FairType<Value> {
	/** Queue an item. @throws {FairPathError} for an invalid path or a duplicate id. */
	add(item: ItemType<Value>): void;
	/** Lease up to `limit` items that this holder can run, fairly across the tree. */
	take(holder: HolderType, limit: number): readonly LeaseType<Value>[];
	/** End a lease. `heldMs` corrects the charge so long work uses no more than its share. */
	settle(lease: LeaseType<Value>, heldMs: number): void;
	/** Remove a queued item. Returns false when it is not queued. */
	remove(id: string): boolean;
	/** Set or clear the policy of every node at this path, in every band. Takes effect on the next take. */
	configure(path: PathType, policy: NodePolicyType | undefined): void;
	/** Set or clear the limits of a shared key. */
	configureConstraint(key: string, policy: ConstraintPolicyType | undefined): void;
	/** Tree with passes, active and queued counts, and block reasons. */
	snapshot(prefix?: PathType): FairSnapshotType;
	/** Where an item is and why it is not taken now. */
	explain(id: string): ExplainType;
	/** Queued and leased item counts. */
	readonly size: { readonly queued: number; readonly leased: number };
}
