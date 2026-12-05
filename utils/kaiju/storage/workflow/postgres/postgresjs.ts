/**
 * Save jobs and progress through a borrowed Postgres.js pool or `@kaiju-ind/sql` database. The application creates
 * and closes the pool. @module
 */
import type { EffectEncoded } from '@kaiju-ind/capability/effect';
import * as telemetry from '@kaiju-ind/telemetry/instrument';
import postgresjs from 'postgres';
import type { Options, Sql, TransactionSql } from 'postgres';
import * as codec from '@kaiju-ind/schema/codec';
import type { Contract } from '@kaiju-ind/schema/codec';
import * as schema from '@kaiju-ind/schema';
import * as record from '@kaiju-ind/collection/record';
import { constraint, ExecutionError, partition, placement } from '@kaiju-ind/workflow';
import type { ComputeType, EngineAffinityType } from '@kaiju-ind/workflow';
import {
	address,
	ControlOptionsSchema,
	ControlSchema,
	decode,
	encode,
	fingerprint,
	identity,
	OutcomeSchema,
	PolicySchema,
	RateLimitedError,
	ReferenceSchema,
	StateSchema,
} from '@kaiju-ind/workflow/execution';
import type {
	ActivationType,
	AdmissionType,
	AttemptType,
	Claim,
	ContinuationType,
	ControlOptions,
	ControlType,
	ExecutionStore,
	HostType,
	IdentityType,
	IntentType,
	JobType,
	OutcomeType,
	PolicyType,
	ReferenceType,
	SnapshotType,
	SubmitRateType,
	TakeOptions,
} from '@kaiju-ind/workflow';
import * as sql from '@kaiju-ind/sql/postgres';
import { executor, isClient, toDatabase } from '@kaiju-ind/sql/postgres/postgresjs';
import { temporal } from '@kaiju-ind/duration/temporal';
import type { Temporal } from '@kaiju-ind/duration/temporal';
import * as tables from './schema/mod.ts';
import type { Database, Executor, Statement } from '@kaiju-ind/sql/postgres';
import { readOnly, type Source } from './connection.ts';
import {
	backlog as hints,
	capacity as units,
	cleanups,
	constraints,
	history,
	hosts,
	jobs,
	maintenance,
	partitions,
	runs,
	settings,
	shared,
	timings,
} from './statements/mod.ts';
import * as fair from './fair.ts';
import * as pick from './pick.ts';
import * as continuation from './continuation.ts';

/** What a claim reads to pick fair leaves, and keeps current in memory as it claims (see {@link pick}). */
type PickType = pick.StateType;

/** A host's own unit dimensions for one claim transaction: its capacity, and what is still free. */
interface UnitsType {
	readonly total: Readonly<Record<string, number>>;
	readonly free: Record<string, number>;
}
const noUnits: UnitsType = Object.freeze({ total: Object.freeze({}), free: {} });

/** Validate a claim's host units and compute what is free. */
function hostUnits(options: TakeOptions): UnitsType {
	const total = options.units ?? {};
	const free: Record<string, number> = {};
	for (const [unit, amount] of Object.entries(total)) {
		if (!Number.isSafeInteger(amount) || amount < 1) {
			throw new RangeError(`Host units of ${unit} must be a positive whole number.`);
		}
		const held = options.held?.[unit] ?? 0;
		if (!Number.isSafeInteger(held) || held < 0) throw new RangeError(`Held units of ${unit} must be a whole number.`);
		free[unit] = amount - held;
	}
	return { total, free };
}

/** Whether a job's demand of each host dimension fits what is free. */
function fits(units: UnitsType, demand: Readonly<Record<string, number>> | null): boolean {
	if (demand === null) return true;
	for (const [unit, free] of Object.entries(units.free)) if ((demand[unit] ?? 0) > free) return false;
	return true;
}

/** Take a claimed job's demand off what is free, so the next claim of the batch sees it. */
function use(units: UnitsType, demand: Readonly<Record<string, number>> | null): void {
	if (demand === null) return;
	for (const unit of Object.keys(units.free)) units.free[unit]! -= demand[unit] ?? 0;
}

/** The store's `#claimAt` found no ready job at the leaf at all. */
const empty: unique symbol = Symbol('empty');

/** Native Postgres.js transaction. It remains usable by domain SQL, not just the adapter. */
export type Transaction = TransactionSql;
/** The transaction a store hands domain SQL: native for a Postgres.js pool, an `Executor` for any other database. */
type Tx = Transaction | Executor;
/**
 * Identify one business write and describe how to read its result.
 * Reuse the same key, input, and contract on retry so a committed receipt can be recognized.
 */
export interface WriteOptions<Input, Value> {
	/** Stable key within this activity job. Reusing it with changed input or contract causes a conflict. */
	readonly key: string;
	/** Plain data used to fingerprint the write. Retries must supply the same data; do not pass live resources. */
	readonly input: Input;
	/**
	 * Schema or codec that encodes and validates the saved result. Keep the result within the policy byte
	 * limit.
	 */
	readonly result: Contract<unknown, Value>;
	/**
	 * Stable version for the meaning of this write. Defaults to `key`.
	 * Changing the result schema alone does not change the saved contract identity.
	 */
	readonly contract?: string;
}
/**
 * A saved write result. A newly returned receipt remains provisional until its enclosing transaction
 * commits.
 */
export interface ReceiptType<Value> {
	/** Validated committed value, or a provisional value until the enclosing transaction commits. */
	readonly value: Value;
}
/**
 * Read or save a result inside `store.transaction`.
 * Call `get()` before changing business data. If it returns a receipt, return that
 * receipt from the callback. Otherwise do the write and return `save(value)`.
 *
 * These methods accept calls only while the callback is running. Calls execute
 * in order and finish before commit or rollback. A failed call aborts the transaction
 * even if the callback catches its error or does not await its promise.
 */
export interface Receipt<Value> {
	/**
	 * Read this write's saved result in the current transaction. A miss means the application must do the
	 * write.
	 */
	get(): Promise<ReceiptType<Value> | undefined>;
	/** Validate and save a provisional receipt in this same native transaction, never in another connection. */
	save(value: Value): Promise<ReceiptType<Value>>;
}
/** One bounded maintenance pass. The budget counts every deleted runtime row, not only runs. */
export interface PruneResult {
	readonly deleted: number;
	readonly runs: number;
	readonly families: number;
	/** Another eligible family or a partly pruned family remains; concurrent maintenance can change this hint. */
	readonly more: boolean;
}
/**
 * Borrowed store with transactional domain writes. No pool is opened or migrated by construction. `T` is the
 * transaction domain SQL receives: the native Postgres.js transaction, or an `Executor` on another database.
 */
export interface StoreType<T = Transaction> extends ExecutionStore {
	/**
	 * Claim up to `limit` (1 to 64) eligible activities in one transaction, in fair order. The jobs and their order
	 * equal the same number of single claims. Fairness charges are written once per node for the whole batch.
	 * `options` passes the host's own unit dimensions and what it holds (see {@link TakeOptions}).
	 */
	takeMany(
		host: HostType,
		definitions: readonly IdentityType[],
		limit: number,
		finalizer?: boolean,
		options?: TakeOptions,
	): Promise<readonly JobType[]>;
	/** Explicitly delete expired, wholly terminal families using a total row budget of 1..1000. */
	prune(options: { readonly limit: number }): Promise<PruneResult>;
	/**
	 * Check the claim, then commit business SQL and its receipt together.
	 * The callback must return a receipt from its own `get()` or `save()` call.
	 * Wait for this method to succeed before treating a newly saved value as committed.
	 */
	transaction<Input, Value>(
		claim: Claim | undefined,
		options: WriteOptions<Input, Value>,
		callback: (tx: T, receipt: Receipt<Value>) => Promise<ReceiptType<Value>>,
	): Promise<ReceiptType<Value>>;
	/**
	 * Read an existing write receipt while this attempt has permission, before reopening source bytes or
	 * calling a receiver.
	 */
	getReceipt<Input, Value>(
		claim: Claim | undefined,
		options: WriteOptions<Input, Value>,
	): Promise<ReceiptType<Value> | undefined>;
	/**
	 * Set a fairness node's weight (milli-units, 1000 = 1.0), running-attempt limit, rate and pause, or clear them
	 * with `null`. `path` is band first; a path without a band applies to every band. A band itself takes only a weight
	 * from {@link partition.bandFloor} to {@link partition.bandCeiling}, so every band keeps a share. `revision` must
	 * match.
	 */
	configurePartition(
		path: readonly string[],
		policy: {
			readonly weight?: number;
			readonly maxActive?: number;
			readonly rate?: constraint.RateType;
			readonly paused?: boolean;
		} | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }>;
	/**
	 * Set the namespace's oldest-first sweep: 1 claim in `every` (default 16, 0 turns it off) takes the oldest ready
	 * job when it waited longer than `ageMs` (default 60 000). `null` restores the defaults. `revision` must match;
	 * a namespace that never saved settings has revision 0. Hosts see a change once their pick state is read again.
	 */
	configureSweep(
		sweep: { readonly every?: number; readonly ageMs?: number } | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }>;
	/**
	 * Set a shared limit key's running-attempt limit, rate and pause, or clear them with `null`. `revision` must match.
	 * `share` caps the units one tenant, the first partition segment of a run, holds at once; it needs `maxActive`.
	 */
	configureConstraint(
		key: string,
		policy: {
			readonly maxActive?: number;
			readonly share?: number;
			readonly rate?: constraint.RateType;
			readonly paused?: boolean;
		} | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }>;
}
/** One executor per native pool or transaction, so statements run on exactly that connection. */
const executors = new WeakMap<object, Executor>();

/** The `@kaiju-ind/sql` executor of a native Postgres.js pool or transaction; an executor stays as it is. */
function on(native: Native): Executor {
	if (!isClient(native)) return native as Executor;
	let found = executors.get(native);
	if (found === undefined) executors.set(native, found = executor(native));
	return found;
}

/** Run a statement and decode its rows. */
function rows<Row>(native: Native, statement: Statement<Row>): Promise<Row[]> {
	return sql.rows(on(native), statement);
}

/** Run a statement and return its one row, if any. */
function one<Row>(native: Native, statement: Statement<Row>): Promise<Row | undefined> {
	return sql.one(on(native), statement);
}

/** Run a statement and ignore its rows. */
function exec(native: Native, statement: Statement<unknown>): Promise<void> {
	return sql.execute(on(native), statement);
}

/**
 * Run calls whose statements do not depend on each other's results, in the given order. On a Postgres.js connection
 * every call starts at once and the statements are pipelined: sent together and run by the server in the order given,
 * in one round trip. Any other executor runs them one after another. Either way the server sees the same statements in
 * the same order, so locks and reads behave exactly as with one await per statement:
 *
 * ```text
 *  one await each     send A, wait, send B, wait, send C, wait        3 round trips
 *  pipe               send A, B, C, wait                              1 round trip
 * ```
 *
 * Each call must issue its first statement before its first await, as the store helpers do.
 */
async function pipe<T extends readonly unknown[]>(
	native: Native,
	calls: { readonly [K in keyof T]: () => Promise<T[K]> },
): Promise<T> {
	if (isClient(native)) return await Promise.all(calls.map((call) => call())) as unknown as T;
	const results: unknown[] = [];
	for (const call of calls) results.push(await call());
	return results as unknown as T;
}

/**
 * Writes whose results a claim does not need. On a Postgres.js connection each write starts at once and is not
 * awaited, so it is pipelined with whatever statement comes next, and {@link Writes.flush} waits for all of them. The
 * server still runs every write before the statements sent after it, so later reads in the same transaction see it.
 * Any other executor runs each write as it is added.
 *
 * ```text
 *  claim job, start attempt, charge band, charge org    4 writes, then commit
 *  one await each                                        4 round trips
 *  Writes                                                1 round trip, shared with the commit wait
 * ```
 */
class Writes {
	readonly #native: Native;
	readonly #pending: Promise<void>[] = [];
	/** Tenant unit keys this transaction added rows for; the store remembers them only once it commits. */
	readonly seeded: string[] = [];
	constructor(native: Native) {
		this.#native = native;
	}
	/** Send one write. Resolves at once on a pipelined connection; the write's own outcome comes from {@link flush}. */
	async add(statement: Statement<unknown>): Promise<void> {
		if (!isClient(this.#native)) return await exec(this.#native, statement);
		const sent = exec(this.#native, statement);
		// Handled here so a failure waits for flush or failure() instead of becoming an unhandled rejection.
		sent.catch(() => {});
		this.#pending.push(sent);
	}
	/** Wait for every sent write; the first failure rejects. */
	async flush(): Promise<void> {
		await Promise.all(this.#pending.splice(0));
	}
	/**
	 * The first write that failed, in send order. A failed write aborts the transaction, so a later statement fails
	 * with a generic error; this returns the cause instead.
	 */
	async failure(): Promise<unknown> {
		for (const sent of this.#pending.splice(0)) {
			const failed = await sent.then(() => undefined, (error: unknown) => error ?? new Error('write failed'));
			if (failed !== undefined) return failed;
		}
	}
}

/** A saved time in the ISO form `Date.toISOString` writes, which replayed workflow code already received. */
/** A rated node or key and the theoretical arrival time to save once its start happens. */
interface AdvanceType {
	readonly path: string;
	readonly tat: Temporal.Instant;
}

/** Largest `maxActive` of a constraint key. Each unit is one `capacity` row. */
const maxUnitsPerKey = 100_000;

/** The tenant of a run for a key's `share`: the first segment of its partition. */
function tenant(encoded: string): string {
	const at = encoded.indexOf(partition.separator);
	return at === -1 ? encoded : encoded.slice(0, at);
}

/** Host generations whose lineage a view keeps. A full cache is cleared and refilled, one read per host. */
const maxLineages = 1024;

/** What one job's constraint keys allow: rate state to save, units to hold, and each key's limit for the charge. */
interface AllowedType {
	readonly advances: AdvanceType[];
	readonly holds: { readonly key: string; readonly slots: readonly number[] }[];
	/** `max_active` of each limited key, the capacity of that key in the dominant-share charge. */
	readonly capacity: Record<string, number>;
}

/**
 * Apply the GCRA rule to one locked row. Returns `undefined` for a row without a rate, `null` when the rate refuses a
 * start now, or the new theoretical arrival time.
 */
function rated(
	row: {
		readonly rate_milli: number | null;
		readonly burst: number | null;
		readonly tat: Temporal.Instant | null;
		readonly now: Temporal.Instant;
	},
): Temporal.Instant | null | undefined {
	if (row.rate_milli === null) return undefined;
	const result = constraint.gcra({
		tat: row.tat?.epochMilliseconds ?? null,
		now: row.now.epochMilliseconds,
		milli: row.rate_milli,
		burst: row.burst ?? 1,
	});
	return result.allowed ? temporal.Instant.fromEpochMilliseconds(Math.ceil(result.tat)) : null;
}

function iso(instant: Temporal.Instant): string {
	return instant.toString({ fractionalSecondDigits: 3, roundingMode: 'trunc' });
}

/** Tracks only transactions admitted through begin; query-shaped foreign objects cannot join. */
const transactions = new WeakMap<object, { database: Source; active: boolean }>();

/**
 * Open a transaction that `client.in(tx)` can join.
 * Register its database and callback lifetime so job acceptance can share the business commit.
 * A transaction from another database, or one used after this callback exits, is rejected.
 * On a Postgres.js pool `tx` is the native transaction; on any other database it is an `Executor`.
 */
export function begin<Value>(database: Sql, callback: (tx: Transaction) => Promise<Value>): Promise<Value>;
export function begin<Value>(database: Database, callback: (tx: Executor) => Promise<Value>): Promise<Value>;
export async function begin<Value>(database: Source, callback: (tx: never) => Promise<Value>): Promise<Value> {
	const work = async (tx: Tx) => {
		const lifetime = { database, active: true };
		transactions.set(tx, lifetime);
		try {
			return await callback(tx as never);
		} finally {
			lifetime.active = false;
		}
	};
	return isClient(database) ? await database.begin(work) as Value : await database.begin(work);
}

/** Read-only migration evidence. It can become stale before migrate() obtains its lock. */
export interface MigrationStatusType {
	/** Saved revision, or undefined before installation. */
	readonly current: number | undefined;
	/** Exact revision supported by this library. */
	readonly target: number;
	/** Compatibility of the saved revision; incompatible revisions never become an implicit downgrade. */
	readonly state: 'uninstalled' | 'current' | 'upgrade' | 'incompatible';
	/** Whether an unexpired, non-draining host currently prevents an upgrade. */
	readonly activeWorkers: boolean;
}
/**
 * Read version and draining evidence in one read-only repeatable-read transaction. This takes no migration
 * advisory lock and applies no DDL. Concurrent schema changes can invalidate this observation; migrate()
 * always repeats its checks after obtaining the authoritative migration lock.
 */
export async function migrationStatus(options: { readonly database: Source }): Promise<MigrationStatusType> {
	return await readOnly(options.database, async (tx) => {
		const present = (await sql.one(tx, tables.present))!;
		let current: number | undefined;
		if (present.version) {
			current = (await sql.one(tx, tables.stored))?.version;
			if (current === undefined || current < 1) {
				return Object.freeze({
					current,
					target: tables.revision,
					state: 'incompatible' as const,
					activeWorkers: false,
				});
			}
		}
		const active = present.hosts ? await sql.rows(tx, tables.activeHost) : [];
		return Object.freeze({
			current,
			target: tables.revision,
			state: current === undefined
				? 'uninstalled' as const
				: current === tables.revision
				? 'current' as const
				: current < tables.revision
				? 'upgrade' as const
				: 'incompatible' as const,
			activeWorkers: active.length > 0,
		});
	});
}
/** An explicit forward-only maintenance plan; applying it remains a separate migrate() call. */
export interface MigrationPlanType {
	/** Snapshot evidence used to explain the plan. */
	readonly status: MigrationStatusType;
	/** Whether maintenance may currently proceed; current schemas need no draining or DDL. */
	readonly ready: boolean;
	/** Bounded authored transitions, not arbitrary caller-supplied SQL. */
	readonly steps: readonly Readonly<{ from: number | undefined; to: number; action: 'install' | 'upgrade' }>[];
}
/** Inspect installation/upgrade requirements without changing schema or draining hosts. */
export async function planMigrations(options: { readonly database: Source }): Promise<MigrationPlanType> {
	const status = await migrationStatus(options);
	const steps = status.state === 'uninstalled' || status.state === 'upgrade'
		? [
			Object.freeze({
				from: status.current,
				to: status.target,
				action: status.state === 'uninstalled' ? 'install' as const : 'upgrade' as const,
			}),
		]
		: [];
	return Object.freeze({
		status,
		ready: status.state === 'current' || (status.state !== 'incompatible' && !status.activeWorkers),
		steps: Object.freeze(steps),
	});
}

/** Explicit maintenance. Current revisions run no DDL; an upgrade requires drained workers. */
export async function migrate(options: { readonly database: Source }): Promise<void> {
	await toDatabase(options.database).begin(async (tx) => {
		await sql.execute(tx, tables.migrationLock);
		const present = (await sql.one(tx, tables.present))!;
		if (present.version) {
			const current = (await sql.one(tx, tables.stored))?.version;
			if (current === undefined || current < 1 || current > tables.revision) throw new ExecutionError('schema_version');
			if (current === tables.revision) return;
		}
		if (present.hosts && (await sql.rows(tx, tables.activeHost)).length) {
			throw new ExecutionError('migration_workers_active', 'Drain workers before upgrading the execution schema.');
		}
		// Registration shares the migration lock. Old workers and unrelated database readers still need operational draining.
		await sql.execute(tx, tables.lockTimeout);
		for (const statement of [...tables.prepare, ...tables.install]) await sql.execute(tx, statement);
		if ((await sql.one(tx, tables.stored))?.version !== tables.revision) throw new ExecutionError('schema_version');
	});
}

/** Validate rows read from storage before using them as runtime values. */
const RunSchema = schema.define((input) => {
	if (!record.is(input)) schema.reject('Saved workflow row must be an inert record.');
	if (!Object.hasOwn(input, 'input')) schema.reject('Saved workflow input is required.');
	const id = ReferenceSchema.parse({
		id: input.id,
		namespace: 'row',
		scope: input.scope,
		definition: { kind: input.kind, id: input.definition, version: input.version },
	});
	const integer = (value: unknown): number => {
		if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
			schema.reject('Expected a stored safe integer.');
		}
		return value;
	};
	const nullableText = (value: unknown): string | null => {
		if (value !== null && typeof value !== 'string') schema.reject('Expected stored text or null.');
		return value;
	};
	// Validate the family UUID with the same reference contract. Extra SQL columns stay outside the returned record.
	const family = ReferenceSchema.parse({ ...id, id: input.family }).id;
	return {
		id: id.id,
		location: input.location == null ? undefined : placement.SelectionSchema.parse(input.location),
		trace: telemetry.saved(input.trace),
		scope: id.scope,
		kind: id.definition.kind,
		definition: id.definition.id,
		version: id.definition.version,
		input: input.input,
		policy: PolicySchema.parse(input.policy),
		state: StateSchema.parse(input.state),
		control: ControlSchema.parse({ paused: input.paused, revision: input.control_revision }),
		epoch: integer(input.epoch),
		generation: integer(input.generation),
		family,
		parent: nullableText(input.parent),
		outcome: input.outcome === null ? null : OutcomeSchema.parse(input.outcome),
		reason: nullableText(input.reason),
		successors: integer(input.successors),
		children: integer(input.children),
		chain_root: ReferenceSchema.parse({ ...id, id: input.chain_root }).id,
		chain_index: integer(input.chain_index),
		continued_to: nullableText(input.continued_to),
		continuation: input.continuation ?? null,
		// Rows read before revision 4 columns exist fall back to the default tree position.
		partition: typeof input.partition === 'string' ? input.partition : partition.encode(partition.defaultPartition),
		priority: partition.priority(typeof input.priority === 'number' ? input.priority : partition.defaultPriority),
	};
});
type RunType = schema.Output<typeof RunSchema>;
type Native = Tx | Sql;
/** One saved job, decoded with the column types. */
type JobRow = sql.RowOf<typeof tables.jobs.columns>;
/** Required order: registration share lock, run update lock, job update lock, then application domain locks. */
type GuardType = { run: RunType; job: JobRow | undefined };
const terminal = ['completed', 'failed', 'cancelled', 'continued'];

/**

 * Create a store view for one namespace. Borrow the application pool without querying, migrating, or

 * starting workers.

 */
export function open(options: OpenOptions<Sql>): StoreType;
/**
 * Create a store view on any `@kaiju-ind/sql` database, such as a `pg` pool bound by `@kaiju-ind/sql/postgres/pg`.
 * Domain SQL receives an `Executor`, and workers poll: `notifications` must stay off, since the port has no `LISTEN`.
 */
export function open(options: OpenOptions<Database>): StoreType<Executor>;
export function open(options: OpenOptions<Source>): StoreType<Tx> {
	if (!options.namespace.trim() || options.namespace.length > 128) {
		throw new TypeError('Namespace must contain 1..128 characters.');
	}
	const pool = isClient(options.database);
	if (options.notifications && !pool) {
		throw new TypeError('Notifications need a Postgres.js pool; other databases poll.');
	}
	return new Store(
		options.database,
		options.namespace,
		options.notifications ?? pool,
		telemetry.get(options),
		new pick.Cache(options.pick?.maxAgeMs),
		fair.settling(options.settle),
	);
}

/** Options for {@link open}. */
export interface OpenOptions<D extends Source> {
	/** The borrowed pool or database. The store never closes it. */
	readonly database: D;
	readonly namespace: string;
	/** Wake workers through `LISTEN`. Defaults to on for a Postgres.js pool, and must be off otherwise. */
	readonly notifications?: boolean;
	readonly instrument?: telemetry.Instrument;
	/**
	 * The per-host cache of the fair pick state (see {@link pick}). A claim reuses the backlog and passes it read
	 * before, and reads them again in the claim transaction once they are older than `maxAgeMs` (default 250). `0`
	 * reads them in every claim. A stale view can cost fairness for at most that long; it never admits a claim that a
	 * limit, pause or key would refuse.
	 */
	readonly pick?: { readonly maxAgeMs?: number };
	/**
	 * The held-time correction at settle (see {@link fair.correction}). A held time or an expected time below
	 * `floorMs` (default 100) counts as `floorMs`, so attempts shorter than that are never corrected: their
	 * differences are timer and round-trip noise. `correct: false` keeps every claim charge as it was. The expected
	 * times are still saved, so turning the correction on later starts from real averages.
	 */
	readonly settle?: fair.SettleOptions;
}

/** Save queue and progress changes. Closing this adapter view never closes the borrowed SQL pool. */
class Store implements StoreType<Tx> {
	readonly namespace: string;
	readonly capabilities = Object.freeze([
		'postgres.transactions',
		'postgres.receipts',
		'reserved.successors',
		'workflow.activities',
		'workflow.children',
		'workflow.timers',
		'workflow.events',
		'workflow.controls',
		'workflow.cleanup',
		'workflow.continue',
		'effects.progress',
		'workflow.rate',
	]);
	/** Borrowed query pool or database. Disposal closes this view and its listeners, never this pool. */
	#database: Source;
	/** Reject new work on this view after disposal starts; the caller still owns the pool. */
	#closed = false;
	/** When disabled, subscriptions do not acquire a LISTEN connection and callers can poll. */
	#notifications: boolean;
	#instrument: telemetry.Instrument;
	/** Close callbacks for the LISTEN connections owned by this view. */
	#subscriptions = new Set<() => Promise<void>>();
	/**
	 * Only claims created by this store can authorize writes. A guessed job ID or copied fields are
	 * insufficient.
	 */
	/** Fair claims this view tried, which decides the claims that may sweep. */
	#tried = 0;
	/** Claims this view issued, with the moment each was issued, for the held time at settle. */
	#claims = new WeakMap<Claim, number>();
	/** Pick state between claims of this view, keyed by eligible set. */
	#picks: pick.Cache;
	/** Lineage and affinity of each host generation this view has checked; a generation never changes them. */
	readonly #lineages = new Map<string, { readonly compute: unknown; readonly affinity: unknown }>();
	/** Tenant unit keys, with their limit, whose rows a committed claim added. See {@link Store.configureConstraint}. */
	readonly #seeded = new Set<string>();
	/** The settle correction settings of this view. */
	#correction: fair.SettleType;
	/** The expected held time per definition (JSON of its identity) this view last saved, in milliseconds. */
	#averages = new Map<string, number>();
	constructor(
		database: Source,
		namespace: string,
		notifications: boolean,
		instrument: telemetry.Instrument,
		picks: pick.Cache = new pick.Cache(),
		settle: fair.SettleType = fair.settling(),
	) {
		this.#picks = picks;
		this.#correction = settle;
		this.#instrument = instrument;
		this.#database = database;
		this.#notifications = notifications;
		this.namespace = namespace;
	}
	/** Close this view's notification connections without closing the borrowed query pool. */
	async [Symbol.asyncDispose](): Promise<void> {
		this.#closed = true;
		await Promise.all([...this.#subscriptions].map((close) => close()));
		this.#picks.close();
	}
	/** Own one notification connection for this subscription. Closing it also releases any reconnected session. */
	async subscribe(notify: () => void): Promise<() => Promise<void>> {
		this.#assert();
		if (!this.#notifications || !isClient(this.#database)) return async () => {};
		let active = true;
		// Postgres.js itself clones these parsed options for LISTEN. Its public constructor
		// type omits parsed host/port arrays, so keep this adaptation at the driver boundary.
		const options = (this.#database as Sql).options;
		const listener = postgresjs({ ...options, max: 1, onclose() {} } as unknown as Options<Record<string, never>>);
		/** Release this subscription once, including after LISTEN reconnects. */
		const close = async () => {
			if (!active) return;
			active = false;
			this.#subscriptions.delete(close);
			await listener.end({ timeout: 1 });
		};
		this.#subscriptions.add(close);
		try {
			await listener.listen('utils_workflow', (namespace) => {
				if (active && namespace === this.namespace) notify();
			}, () => {
				if (active) notify();
			});
			this.#assert();
			return close;
		} catch (error) {
			await close();
			throw error;
		}
	}

	/** Find runnable work and saved deadlines for the slots this worker can fill. */
	async next(options?: {
		readonly workflows?: readonly IdentityType[];
		readonly activities: readonly IdentityType[];
		readonly finalizers: readonly IdentityType[];
	}): Promise<number | undefined> {
		this.#assert();
		const found = (await one(this.#database, maintenance.next(this.namespace, options)))!;
		if (found.due === null) return undefined;
		// Round up to whole milliseconds, never below zero, as the deadline's distance from database time.
		const distance = Number(found.due.epochNanoseconds - found.now.epochNanoseconds) / 1_000_000;
		return Math.max(0, Math.ceil(distance));
	}

	/** Reject new work after disposal; an open application pool does not reopen this view. */
	#assert(): void {
		if (this.#closed) throw new ExecutionError('store_closed');
	}
	/**
	 * Run an adapter operation on one connection with finite SQL and lock waits.
	 * The transaction timeout also covers time spent awaiting application code.
	 * These limits belong to this transaction and do not change the borrowed pool defaults.
	 * They start after connection admission and require a responsive server. The
	 * application owns pool queue limits and transport failure detection.
	 */
	#transaction<Value>(callback: (tx: Tx) => Promise<Value>): Promise<Value> {
		this.#assert();
		return begin(this.#database as Database, async (tx: Tx) => {
			// Locks and transactions are bounded even if a caller waits inside its callback. On a Postgres.js connection the
			// limits are pipelined with the callback's first statements: the server still runs them first, so they bound
			// every later statement, but they cost no round trip of their own.
			if (!isClient(tx)) {
				for (const statement of shared.limits()) await exec(tx, statement);
				return await callback(tx);
			}
			const limits = Promise.all(shared.limits().map((statement) => exec(tx, statement)));
			limits.catch(() => {});
			try {
				const value = await callback(tx);
				await limits;
				return value;
			} catch (error) {
				// A failed limit aborts the transaction, so every later statement fails too. Report the first cause.
				const cause = await limits.then(() => undefined, (failure: unknown) => failure);
				throw cause ?? error;
			}
		});
	}
	/** Accept only a live transaction opened by begin() on this exact borrowed pool. */
	#native(input: unknown): Tx {
		if ((typeof input !== 'function' && typeof input !== 'object') || input === null) {
			throw new ExecutionError('transaction_binding');
		}
		const entry = transactions.get(input);
		if (!entry?.active || entry.database !== this.#database) throw new ExecutionError('transaction_binding');
		return input as Tx;
	}
	/** Build a public reference from saved identity, without exposing the mutable run row. */
	#ref(run: Pick<RunType, 'id' | 'scope' | 'kind' | 'definition' | 'version'>): ReferenceType {
		return ReferenceSchema.parse({
			id: run.id,
			namespace: this.namespace,
			scope: run.scope,
			definition: { kind: run.kind, id: run.definition, version: run.version },
		});
	}
	/** Reject malformed references and references owned by another namespace. */
	#reference(ref: ReferenceType): void {
		this.#assert();
		if (ReferenceSchema.parse(ref).namespace !== this.namespace) throw new ExecutionError('reference_conflict');
	}
	/** Require the saved scope and exact definition as well as the namespace and UUID checked by the caller. */
	#matches(run: RunType, ref: ReferenceType): void {
		if (address(this.#ref(run).definition) !== address(ref.definition) || run.scope !== ref.scope) {
			throw new ExecutionError('reference_conflict');
		}
	}
	/**
	 * Read and validate one namespace-owned row; mutating callers request its update lock before
	 * dependent writes.
	 */
	async #run(tx: Native, id: string, lock = false): Promise<RunType> {
		const found = await one(tx, runs.run(this.namespace, id, lock));
		if (!found) throw new ExecutionError('not_found');
		return RunSchema.parse(found);
	}
	/**
	 * Read the installed revision and required schema features before declaring this store ready. No
	 * migration runs implicitly.
	 */
	async check(signal?: AbortSignal): Promise<void> {
		this.#assert();
		signal?.throwIfAborted();
		// Refuse a partially installed or incompatible schema before accepting worker readiness: the revision must match
		// and every column this revision defines must exist with its type.
		const tx = on(this.#database);
		const stored = await sql.one(tx, tables.stored, { signal }).catch((error) => {
			signal?.throwIfAborted();
			if ((error as { code?: unknown }).code === '42P01') return undefined;
			throw error;
		});
		const found = new Set(
			(await sql.rows(tx, tables.installed, { signal })).map((item) => `${item.table}.${item.column} ${item.type}`),
		);
		signal?.throwIfAborted();
		if (stored?.version !== tables.revision || [...tables.expected].some((item) => !found.has(item))) {
			throw new ExecutionError('schema_version');
		}
	}
	/** Admit a root request or a guarded successor, optionally in the caller's own transaction. */
	async accept(input: AdmissionType, native?: unknown): Promise<ReferenceType> {
		this.#assert();
		const work = async (tx: Tx) => {
			const parent = input.claim === undefined ? undefined : (await this.#guard(tx, input.claim)).run;
			if (
				parent && (parent.scope !== input.scope || await fingerprint(parent.policy) !== await fingerprint(input.policy))
			) throw new ExecutionError('successor_policy');
			return await this.#accept(tx, input, parent, 'successor');
		};
		return native === undefined ? await this.#transaction(work) : await work(this.#native(native));
	}
	/**
	 * Admit one run. Admissions that share a limit run one at a time; others run in parallel.
	 *
	 * ```text
	 * root            -> lock (namespace, policy id, policy version)  pending-root limits are per policy
	 * child/successor -> lock (namespace, parent run)                 the parent's counters are per parent
	 * duplicate key   -> INSERT .. ON CONFLICT DO NOTHING, then read the saved run and compare it
	 * ```
	 *
	 * Before this change one namespace-wide lock serialized every admission. The keys above keep each guarantee
	 * that lock gave: limits are checked and charged under the lock of the limit they belong to, and a key admitted
	 * twice resolves to one run or an `admission_conflict`.
	 */
	async #accept(
		tx: Tx,
		input: AdmissionType,
		parent?: RunType,
		relation?: 'child' | 'successor',
		cancellation?: string,
	): Promise<ReferenceType> {
		const policy = PolicySchema.parse(input.policy);
		const contract = identity(input.definition);
		const rules = contract.kind === 'activity'
			? policy.activities.find((entry) => address(entry.definition) === address(contract))
			: policy.workflows.find((entry) => address(entry.definition) === address(contract));
		if (!rules) throw new ExecutionError('definition_policy');
		const location = input.location === undefined && parent?.location === undefined
			? undefined
			: placement.intersect(parent?.location, input.location);
		const digest = await fingerprint(
			location === undefined ? decode(input.input) : { input: decode(input.input), location },
		);
		const policyhash = await fingerprint(policy);
		await exec(
			tx,
			shared.named(
				parent === undefined
					? `${this.namespace}\u001fpolicy\u001f${policy.id}\u001f${policy.version}`
					: `${this.namespace}\u001frun\u001f${parent.id}`,
				shared.keys.admission,
			),
		);
		const keyed = runs.keyed(this.namespace, {
			scope: input.scope,
			kind: contract.kind,
			definition: contract.id,
			key: input.key,
		});
		const read = () => one(tx, keyed);
		const existing = async (found: Awaited<ReturnType<typeof read>>) => {
			if (!found) return undefined;
			if (
				found.fingerprint !== digest ||
				await fingerprint(found.location ?? null) !== await fingerprint(location ?? null) ||
				found.version !== contract.version ||
				found.policyhash !== policyhash || (parent !== undefined && found.family !== parent.family)
			) throw new ExecutionError('admission_conflict');
			return this.#ref(RunSchema.parse(found));
		};
		const before = await existing(await read());
		if (before) return before;
		// A repeated command key returned above without using the rate; a new run must fit the submit rate.
		if (input.rateLimit !== undefined) await this.#submitRate(tx, input.rateLimit);
		const reservation = reserve(policy, contract);
		if (!parent) {
			// Charge a family's root reservation once while any member is live, including after root completion.
			const current = (await one(tx, runs.usage(this.namespace, policy)))!;
			if (
				current.roots >= policy.limits.pendingRoots ||
				current.successors + reservation.successors > policy.limits.reservedSuccessors ||
				current.children + reservation.children > policy.limits.pendingChildren ||
				current.finalizers + reservation.finalizers > policy.limits.pendingFinalizers
			) throw new ExecutionError('admission_capacity');
		} else if (relation === 'successor') {
			const allowed = policy.successors.find((entry) =>
				address(entry.from) === address({ kind: parent.kind, id: parent.definition, version: parent.version })
			);
			if (
				!allowed || parent.successors >= allowed.maximum ||
				!allowed.choices.some((entry) => address(entry) === address(contract))
			) throw new ExecutionError('successor_capacity');
			await exec(tx, runs.addSuccessor(this.namespace, parent.id));
		} else {
			const owner = policy.workflows.find((entry) =>
				entry.definition.id === parent.definition && entry.definition.version === parent.version
			);
			const allowed = owner?.children.find((entry) => address(entry.definition) === address(contract));
			const prior = (await one(tx, runs.children(this.namespace, parent.id, contract)))!.count;
			if (!owner || !allowed || parent.children >= owner.maximumChildren || prior >= allowed.maximum) {
				throw new ExecutionError('child_capacity');
			}
			await exec(tx, runs.addChild(this.namespace, parent.id));
		}
		const id = crypto.randomUUID();
		const inserted = await one(
			tx,
			runs.admit({
				namespace: this.namespace,
				id,
				scope: input.scope,
				key: input.key,
				kind: contract.kind,
				definition: contract.id,
				version: contract.version,
				input: input.input,
				fingerprint: digest,
				policy,
				policyhash,
				state: contract.kind === 'workflow' ? 'ready' : 'waiting',
				family: parent?.family ?? id,
				parent: parent?.id ?? null,
				cancellation: cancellation ?? 'independent',
				reservation,
				trace: telemetry.saved(input.trace) ?? this.#instrument.capture() ?? parent?.trace ?? null,
				location: location ?? null,
				// Children and successors stay in their family's place in the tree.
				partition: parent?.partition ??
					partition.encode(partition.check(input.partition ?? partition.defaultPartition)),
				priority: parent?.priority ?? partition.priority(input.priority ?? partition.defaultPriority),
			}),
		);
		if (!inserted) {
			// Another admission saved this key after the read above, under a different limit lock.
			const raced = await existing(await read());
			if (!raced) throw new ExecutionError('admission_conflict');
			return raced;
		}
		const saved = await this.#run(tx, id);
		if (contract.kind === 'activity') {
			await this.#job(
				tx,
				saved,
				'root',
				contract,
				input.input,
				policy.activities.find((entry) => address(entry.definition) === address(contract))!,
			);
		}
		return this.#ref(saved);
	}
	/**
	 * Use one admission of a submit rate, or throw {@link RateLimitedError} so the transaction saves nothing. The rate
	 * state is a `constraints` row whose key starts with U+001F, so it never meets a configured key:
	 *
	 * ```text
	 *  submit(key)   upsert ␟submit␟key with the caller's rate      locks the row; other submits of key wait here
	 *  gcra          tat - now > tolerance?   yes -> RateLimitedError(retryAt), rolled back
	 *                                         no  -> tat := max(tat, now) + interval
	 * ```
	 */
	async #submitRate(tx: Tx, limit: SubmitRateType): Promise<void> {
		const rate = constraint.rate({ perSecond: limit.perSecond, burst: limit.burst ?? 1 });
		const key = `\u001fsubmit\u001f${limit.key}`;
		const row = (await one(tx, constraints.submit(this.namespace, key, rate)))!;
		const result = constraint.gcra({
			tat: row.tat?.epochMilliseconds ?? null,
			now: row.now.epochMilliseconds,
			milli: rate.milli,
			burst: rate.burst,
		});
		if (!result.allowed) {
			throw new RateLimitedError(limit.key, iso(temporal.Instant.fromEpochMilliseconds(Math.ceil(result.retryAt))));
		}
		await exec(
			tx,
			constraints.advance(this.namespace, key, temporal.Instant.fromEpochMilliseconds(Math.ceil(result.tat))),
		);
	}
	/**
	 * Read a saved run and bounded progress observations after checking its exact reference. Intended
	 * success can precede required finalization.
	 */
	async get(ref: ReferenceType, options: { readonly children?: boolean } = {}): Promise<SnapshotType> {
		this.#reference(ref);
		const run = await this.#run(this.#database, ref.id);
		this.#matches(run, ref);
		const reports = await rows(this.#database, history.reports(this.namespace, run, options.children ?? false));
		return Object.freeze({
			ref: this.#ref(run),
			state: run.state,
			control: run.control,
			...(run.continued_to === null ? {} : { continuedTo: this.#ref({ ...run, id: run.continued_to }) }),
			progressTruncated: reports.length > 1000,
			progress: reports.slice(0, 1000).map((row) => {
				const occurrence = decode(row.occurrence as ReturnType<typeof encode>) as EffectEncoded;
				return {
					job: row.job,
					attempt: row.attempt,
					revision: row.revision,
					effect: occurrence,
					progress: occurrence.value,
					operation: row.path,
					run: ReferenceSchema.parse({
						id: row.run,
						namespace: this.namespace,
						scope: row.scope,
						definition: { kind: row.kind, id: row.definition, version: row.version },
					}),
				};
			}),
			epoch: run.epoch,
			...(run.outcome === null ? {} : { exit: run.outcome }),
			...(run.reason === null ? {} : { reason: run.reason }),
		});
	}
	/** Persist a bounded latest report under the same attempt check used for business writes. */
	async report(claim: Claim, effect: EffectEncoded, sequence: number): Promise<void> {
		if (!Number.isSafeInteger(sequence) || sequence < 1) throw new ExecutionError('progress_sequence');
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, claim);
			const occurrence = decode(encode(effect, run.policy.limits.resultBytes)) as EffectEncoded;
			const old = await one(tx, history.report(this.namespace, run.id, claim.jobId, occurrence.id));
			if (old && old.generation === claim.generation && old.sequence >= sequence) return;
			const saved = encode(occurrence, run.policy.limits.resultBytes);
			const bytes = new TextEncoder().encode(JSON.stringify(saved)).byteLength + occurrence.id.length * 3 + 128;
			await this.#budget(tx, run, bytes - (old?.bytes ?? 0));
			await exec(
				tx,
				history.saveReport({
					namespace: this.namespace,
					run: run.id,
					job: claim.jobId,
					effect: occurrence.id,
					generation: claim.generation,
					sequence,
					attempt: claim.sequence,
					revision: crypto.randomUUID(),
					occurrence: saved,
					bytes,
				}),
			);
		});
	}
	/** Retain early delivery. The run lock serializes delivery, wait installation, timeout, and cancellation. */
	async send(ref: ReferenceType, event: string, key: string, value: ReturnType<typeof encode>): Promise<void> {
		this.#reference(ref);
		if (!event.trim() || event.length > 256 || !key.trim() || key.length > 512) throw new ExecutionError('event_key');
		await this.#transaction(async (tx) => {
			const run = await this.#run(tx, ref.id, true);
			this.#matches(run, ref);
			if (run.kind !== 'workflow') throw new ExecutionError('event_binding');
			const checked = encode(decode(value), run.policy.limits.inputBytes);
			const hash = await fingerprint(checked);
			const old = await one(tx, history.event(this.namespace, run.id, event, key));
			if (old) {
				if (old.fingerprint !== hash) throw new ExecutionError('event_conflict');
				return;
			}
			if (
				run.outcome !== null || run.continuation !== null || run.state === 'blocked' || terminal.includes(run.state)
			) throw new ExecutionError('event_closed');
			const wait = await one(tx, history.waiting(this.namespace, run.id, event, key));
			if (wait && (wait.outcome !== null || wait.expired)) throw new ExecutionError('event_closed');
			const bytes = new TextEncoder().encode(JSON.stringify(checked)).byteLength + event.length * 3 + key.length * 3 +
				128;
			await this.#budget(tx, run, bytes);
			await exec(
				tx,
				history.deliver({
					namespace: this.namespace,
					run: run.id,
					event,
					key,
					value: checked,
					fingerprint: hash,
					bytes,
				}),
			);
			if (wait) {
				const outcome: OutcomeType = {
					type: 'success',
					value: encode({ type: 'received', value: decode(checked) }, run.policy.limits.resultBytes),
				};
				if (await this.#record(tx, run, wait.path, outcome)) await exec(tx, runs.wake(this.namespace, run.id));
			}
		});
	}
	/** All retained event and report data shares the run's explicit history budget. */
	async #budget(tx: Tx, run: RunType, additional: number): Promise<void> {
		const used = (await one(tx, shared.history(this.namespace, run.id)))!.bytes;
		if (used + additional > run.policy.limits.historyBytes) throw new ExecutionError('history_limit');
	}

	/**

	 * Publish one executor lifetime with its definitions and limits. Replacement gets a new generation

	 * so old claims cannot act as the new host.

	 */
	async register(
		id: string,
		definitions: readonly IdentityType[],
		engine: string,
		capacity: { readonly activations: number; readonly activities: number },
		leaseMs: number,
		registration?: { readonly compute?: ComputeType; readonly affinity?: EngineAffinityType },
	): Promise<HostType> {
		const lineage = placement.path(registration?.compute);
		const supplied = registration?.affinity ?? {};
		record.assert(supplied, 'host affinity');
		const affinity = Object.freeze({ ...supplied });
		for (const value of Object.values(affinity)) {
			if (
				!['string', 'boolean', 'number'].includes(typeof value) ||
				(typeof value === 'number' && !Number.isFinite(value))
			) throw new TypeError('Invalid host affinity.');
		}
		return await this.#transaction(async (tx) => {
			// New registrations cannot cross the version check and an actual schema upgrade.
			await exec(tx, tables.registrationLock);
			if ((await one(tx, tables.stored))?.version !== tables.revision) {
				throw new ExecutionError('schema_version');
			}
			await this.#placementLock(tx);
			for (const node of lineage) {
				const saved = await one(tx, hosts.node(this.namespace, node.id));
				if (
					saved &&
					(saved.generation > node.generation ||
						(saved.generation === node.generation && await fingerprint(saved.value) !== await fingerprint(node)))
				) {
					throw new ExecutionError('compute_conflict');
				}
				await exec(tx, hosts.saveNode(this.namespace, { id: node.id, generation: node.generation, value: node }));
			}
			const registered = await one(
				tx,
				hosts.register({
					namespace: this.namespace,
					id,
					definitions: [...definitions],
					engine,
					activations: capacity.activations,
					activities: capacity.activities,
					lease: leaseMs,
					compute: [...lineage],
					affinity,
				}),
			);
			return Object.freeze({ id, generation: registered!.generation });
		});
	}
	/**
	 * Lock ancestors before the live host generation, then let the caller lock its run and job.
	 * Renewal requests an update lock immediately: two shared locks cannot safely upgrade together.
	 * Ordinary guarded operations keep a shared lock so independent attempts can run concurrently.
	 */
	async #host(
		tx: Native,
		host: HostType,
		mode: 'share' | 'update' = 'share',
	): Promise<{ readonly compute: unknown; readonly affinity: unknown }> {
		return (await this.#hostThen(tx, host, mode, [])).path;
	}
	/**
	 * Check a live host generation, as {@link #host} does, then run `after` in the same pipeline. A generation fixes
	 * its lineage and affinity, so once this view has read them, later checks skip that read and send the ancestor
	 * locks, the host lock and `after` together:
	 *
	 * ```text
	 *  first check of a generation   read lineage, then lock ancestors and host, then after   (2 round trips)
	 *  every later check             lock ancestors and host, and after                       (1 round trip)
	 * ```
	 *
	 * The lock order is unchanged: ancestors root first, then the host row, then whatever `after` locks.
	 */
	async #hostThen(
		tx: Native,
		host: HostType,
		mode: 'share' | 'update',
		after: readonly (() => Promise<unknown>)[],
	): Promise<{ readonly path: { readonly compute: unknown; readonly affinity: unknown }; readonly after: unknown[] }> {
		const key = `${host.id}\u0000${host.generation}`;
		let path = this.#lineages.get(key);
		if (path === undefined) {
			path = await one(tx, hosts.lineage(this.namespace, host));
			if (!path) throw new ExecutionError('stale_claim');
		}
		const lineage = path.compute as placement.BoundaryType[];
		// Lock ancestors root first, before the host row, matching registration lock order.
		const results = await pipe(
			tx,
			[
				...lineage.map((node) => () => one(tx, hosts.nodeShare(this.namespace, node.id))),
				() => rows(tx, hosts.guard(this.namespace, host, mode)),
				...after,
			] as const,
		);
		const stale =
			lineage.some((node, index) =>
				(results[index] as { generation: number } | undefined)?.generation !== node.generation
			) || (results[lineage.length] as unknown[]).length !== 1;
		if (stale) {
			this.#lineages.delete(key);
			throw new ExecutionError('stale_claim');
		}
		// The checked generation fixes the lineage and affinity, so callers reuse this read instead of a second one.
		if (this.#lineages.size >= maxLineages) this.#lineages.clear();
		this.#lineages.set(key, path);
		return { path, after: results.slice(lineage.length + 1) };
	}
	/** Serialize topology replacement in this namespace. Claims do not take this lock. */
	async #placementLock(tx: Tx): Promise<void> {
		await exec(tx, shared.named(this.namespace, shared.keys.placement));
	}
	/**
	 * Serialize admission against one limited compute node. Lineages form a tree, and every claim locks its
	 * limited ancestors root first, so two claims always take shared node locks in the same order.
	 */
	async #nodeLock(tx: Tx, node: string): Promise<void> {
		await exec(tx, shared.named(JSON.stringify([this.namespace, node]), shared.keys.node));
	}
	/** Check this worker's free slots one at a time. Release the slot-check lock before running activity code. */
	async #capacity(tx: Tx, host: HostType): Promise<void> {
		await exec(tx, shared.named(JSON.stringify([this.namespace, host.id]), shared.keys.capacity));
	}
	/**
	 * Extend a live host registration, using the database clock.
	 * The generation check rejects a replaced host. Expiry cannot be undone by renewal.
	 * Renew this registration before renewing the attempts that depend on it.
	 */
	async renewHost(host: HostType, leaseMs: number): Promise<void> {
		await this.#transaction(async (tx) => {
			await this.#host(tx, host, 'update');
			await exec(tx, hosts.renew(this.namespace, host, leaseMs));
		});
	}
	/** Stop admission for this generation only; an older host cannot drain its replacement. */
	async leave(host: HostType): Promise<void> {
		await exec(this.#database, hosts.drain(this.namespace, host));
	}
	/**
	 * Create and retain an object-identity permission token; copying its public fields cannot authorize
	 * adapter writes.
	 */
	#claim(run: RunType, jobId: string, generation: number, sequence: number, host: HostType): Claim {
		const claim = Object.freeze({
			runId: run.id,
			jobId,
			epoch: run.epoch,
			generation,
			sequence,
			hostId: host.id,
			hostGeneration: host.generation,
		});
		this.#claims.set(claim, performance.now());
		return claim;
	}
	/**
	 * Claim a ready workflow turn only when the current host has activation capacity. The transaction
	 * records permission before the worker rebuilds code.
	 */
	async activate(host: HostType, definitions: readonly IdentityType[]): Promise<ActivationType | undefined> {
		return await this.#transaction(async (tx) => {
			await this.#host(tx, host);
			await this.#capacity(tx, host);
			const capacity = (await one(tx, runs.activations(this.namespace, host.id)))!;
			if (capacity.active >= capacity.limit) return;
			const found = await one(tx, runs.ready(this.namespace, [...definitions]));
			if (!found) return;
			const run = RunSchema.parse(found);
			if (!definitions.some((entry) => address(entry) === address(this.#ref(run).definition))) {
				await exec(tx, runs.block(this.namespace, run.id, 'missing_version'));
				return;
			}
			const generation = run.generation + 1;
			await exec(
				tx,
				runs.advance(this.namespace, run.id, {
					generation,
					host: host.id,
					hostGeneration: host.generation,
					lease: run.policy.claims.leaseMs,
				}),
			);
			return {
				claim: this.#claim(run, run.id, generation, 0, host),
				ref: this.#ref(run),
				trace: run.trace,
				...(run.location === undefined ? {} : { location: run.location }),
				input: encode(decode(run.input as ReturnType<typeof encode>), run.policy.limits.inputBytes),
				policy: run.policy,
			};
		});
	}
	/**
	 * Reserve an eligible activity and all required ancestor capacity in one transaction. Competing hosts
	 * must not each admit against the same free slot.
	 */
	async take(host: HostType, definitions: readonly IdentityType[], finalizer?: boolean): Promise<JobType | undefined> {
		return (await this.takeMany(host, definitions, 1, finalizer))[0];
	}
	/**
	 * Claim up to `limit` eligible activities in one transaction, in fair order. The host, capacity, backlog and
	 * fairness rows are read once for the whole batch, so a batch of 16 costs far fewer statements than 16 single
	 * claims. Every limit is still checked per job under its row lock, and each claim writes its own job and attempt,
	 * so the jobs and their order equal 16 single claims in a row.
	 *
	 * Fairness charges are summed in memory and written once per node at the end, root first. A busy org's row is
	 * then written once per batch, not once per job, which is what keeps hot rows cheap:
	 *
	 * ```text
	 *  take × 16            band:3 written 16×, org:a written 16×, …
	 *  takeMany(16)         band:3 written 1×,  org:a written 1×,  …   pass = greatest(pass + Σdelta, final pass)
	 * ```
	 *
	 * A batch of more than one job never waits on a limited node or key row that another host holds; it skips that
	 * leaf or job instead. Two batches can therefore not lock rows in opposite orders and deadlock, and the only rows
	 * a batch waits on are the charge rows, which every batch writes in the same order.
	 *
	 * A crash before commit loses no work: the whole batch rolls back and the jobs stay ready.
	 */
	async takeMany(
		host: HostType,
		definitions: readonly IdentityType[],
		limit: number,
		finalizer?: boolean,
		options: TakeOptions = {},
	): Promise<readonly JobType[]> {
		if (!Number.isInteger(limit) || limit < 1 || limit > 64) throw new RangeError('A claim batch is 1 to 64 jobs.');
		const local = hostUnits(options);
		/** The pick state to put back once this claim commits; a rolled-back claim puts nothing back. */
		let kept: { readonly key: string; readonly entry: pick.EntryType } | undefined;
		let seeded: readonly string[] = [];
		const taken = await this.#transaction(async (tx) => {
			const writes = new Writes(tx);
			const work = async () => {
				const taken: JobType[] = [];
				// The host check, the slot-check lock and the free-slot count go out in one round trip.
				const checked = await this.#hostThen(tx, host, 'share', [
					() => this.#capacity(tx, host),
					() => one(tx, jobs.slots(this.namespace, host.id)),
				]);
				const registered = checked.path;
				const capacity = checked.after[1] as { readonly limit: number; readonly active: number };
				let room = Math.min(limit, capacity.limit - capacity.active);
				if (room <= 0) return taken;
				const lineage = registered.compute as placement.BoundaryType[];
				for (const node of lineage) {
					if (node.capacity === undefined) continue;
					// Count and claim under this node's own lock, root first. Hosts that share no limited ancestor
					// never wait for each other; hosts under one limited node take its free units one at a time.
					await this.#nodeLock(tx, node.id);
					const occupied =
						(await one(tx, jobs.occupied(this.namespace, { id: node.id, generation: node.generation })))!;
					room = Math.min(room, node.capacity - occupied.active);
					if (room <= 0) return taken;
				}
				const eligible = {
					definitions: [...definitions],
					lineage,
					affinity: registered.affinity,
					...(finalizer === undefined ? {} : { finalizer }),
				};
				// Fair pick: reuse this host's cached backlog and passes, or read them once, then keep both current in memory
				// as the batch claims, so each next pick sees the charges of the claims before it.
				const key = pick.key(eligible);
				const cached = this.#picks.take(key);
				let loaded = cached?.loaded ?? performance.now();
				let state = cached?.state ?? await this.#hinted(tx, eligible);
				if (state === undefined) return taken;
				const pending = new Map<string, fair.ChargeType>();
				const wait = limit === 1;
				let exact = false;
				let fresh = cached === undefined;
				while (taken.length < room) {
					const job = await this.#claimFair(tx, host, eligible, {
						...state,
						pending,
						writes,
						wait,
						slots: capacity.limit,
						local,
					});
					if (job !== undefined) {
						taken.push(job);
						continue;
					}
					// A cached state can hold stale pauses, limits or running counts that skip every leaf. Before the first
					// claim of this batch (so no charge is pending in memory), read fresh state once and pick again.
					if (!fresh && taken.length === 0) {
						fresh = true;
						const read = await this.#hinted(tx, eligible);
						if (read === undefined) break;
						state = read;
						loaded = performance.now();
						continue;
					}
					// The hint can outlive jobs, and placement, pauses and run locks are only checked at the leaf. When a
					// hinted leaf came up empty, count the ready jobs this host may run once, exactly, and try again.
					if (exact || state.missed.size === 0) break;
					exact = true;
					const counted = await this.#pickState(
						tx,
						fair.backlog(await rows(tx, jobs.leaves(this.namespace, eligible))),
					);
					if (counted === undefined) break;
					loaded = performance.now();
					// Charges already made in this batch stay in `state.saved`; the exact read only adds nodes it lacks.
					for (const [path, row] of counted.saved) if (!state.saved.has(path)) state.saved.set(path, row);
					state.backlog.splice(0, state.backlog.length, ...counted.backlog);
					for (const [path, count] of counted.running) state.running.set(path, count);
					state.missed.clear();
				}
				for (const charge of fair.flush(pending)) await writes.add(partitions.charge(this.namespace, charge));
				// Every claim and charge write went out pipelined; wait for them before the commit.
				await writes.flush();
				kept = { key, entry: { state, loaded } };
				seeded = writes.seeded;
				return taken;
			};
			try {
				return await work();
			} catch (error) {
				// A failed pipelined write aborts the transaction; report it, not the later statement it broke.
				throw (await writes.failure()) ?? error;
			}
		});
		if (kept !== undefined) this.#picks.put(kept.key, kept.entry.state, kept.entry.loaded);
		for (const seed of seeded) {
			if (this.#seeded.size >= maxLineages) this.#seeded.clear();
			this.#seeded.add(seed);
		}
		return taken;
	}
	/** Read the hinted leaves this host may run and the fairness rows above them. */
	async #hinted(native: Native, eligible: jobs.EligibleType): Promise<PickType | undefined> {
		return await this.#pickState(native, fair.hinted(await rows(native, hints.ready(this.namespace, eligible))));
	}
	/**
	 * Read the fairness rows above `backlog` and, when some node on those paths has a limit, the running attempts per
	 * node. Returns `undefined` when no leaf is backlogged.
	 */
	async #pickState(tx: Native, backlog: fair.LeafType[]): Promise<PickType | undefined> {
		if (backlog.length === 0) return;
		const saved = fair.mutable(await rows(tx, partitions.read(this.namespace, fair.nodes(backlog))));
		// Count running attempts only when some node on these paths has a limit.
		const running = [...saved.values()].some((row) => row.max_active !== null)
			? fair.running(fair.backlog(await rows(tx, partitions.actives(this.namespace))))
			: new Map<string, number>();
		const sweep = await one(tx, settings.read(this.namespace));
		return {
			backlog,
			saved,
			running,
			missed: new Set(),
			sweep: sweep === undefined ? fair.defaultSweep : { every: sweep.sweep_every, ageMs: sweep.sweep_age_ms },
		};
	}
	/**
	 * Claim one job at the first fair leaf that has a claimable job, and record the claim in the in-memory backlog,
	 * rows, running counts and pending charges of this transaction.
	 *
	 * A hinted leaf with no ready job this host may take is a miss. It leaves the in-memory backlog of this batch, and
	 * its hint rows are repaired (see {@link #repair}), so the next claim, by any host, skips it.
	 */
	async #claimFair(
		tx: Tx,
		host: HostType,
		eligible: jobs.EligibleType,
		state: PickType & {
			readonly pending: Map<string, fair.ChargeType>;
			/** Wait for limited node and key rows (single claims), or skip what another host holds (batches). */
			readonly wait: boolean;
			/** The host's activity slots: the `slot` capacity a job's dominant share is measured against. */
			readonly slots: number;
			/** The host's own unit dimensions and what is still free; claims in this batch use them up. */
			readonly local: UnitsType;
			/** The batch's pipelined writes; this claim's writes join them. */
			readonly writes: Writes;
		},
	): Promise<JobType | undefined> {
		const { backlog, saved, running, pending, wait, missed, slots, local, sweep, writes } = state;
		// The map itself, not a copy: a copy of 10,000 rows per claim cost more than the pick.
		const rows: fair.SavedType = saved;
		// 1 claim in `sweep.every` of this view tries the leaf of the oldest ready job first, when that job waited past
		// the age limit. Every other claim, and a sweep that finds nothing, follows the fair order.
		this.#tried += 1;
		const swept = sweep.every > 0 && this.#tried % sweep.every === 0
			? fair.swept(backlog, Date.now(), sweep)
			: undefined;
		const order = swept === undefined
			? fair.picks(backlog, rows, 8, running)
			: [swept, ...[...fair.picks(backlog, rows, 8, running)].filter((leaf) => leaf !== swept)];
		for (const leaf of order) {
			// The snapshot may be stale. Recheck each limited node under its row lock, root first, so hosts take a
			// node's last free units one at a time.
			const rated = await this.#underLimits(tx, fair.limited(rows, leaf), wait);
			if (rated === undefined) continue;
			const taken = await this.#claimAt(tx, host, eligible, leaf, wait, slots, local, writes);
			if (taken === empty) {
				missed.add(leaf);
				fair.drop(backlog, leaf);
				await this.#repair(tx, leaf, eligible);
				continue;
			}
			if (taken === undefined) continue;
			const { job, cost } = taken;
			if (leaf === swept) {
				this.#instrument.notice('postgres.workflow.claim.sweep', {
					leaf_depth: leaf.split(partition.separator).length,
				});
			}
			// A rate is spent only by a start that happened. Rated rows are written at once, because the next claim of
			// this batch reads the rate state back under the same lock.
			for (const { path, tat } of rated) await writes.add(partitions.advance(this.namespace, path, tat));
			// The job's dominant share, in plain jobs: 1 unless it holds a larger share of some key than of a slot.
			const charges = fair.charges(backlog, rows, leaf, cost);
			fair.claimed(backlog, saved, running, leaf, charges);
			fair.pend(pending, saved, charges);
			return job;
		}
	}
	/**
	 * Repair the backlog hint of one leaf after a claim found no job there. For each hint row this host may run:
	 *
	 * ```text
	 *  no ready job left                 delete the row             (only if its version is unchanged)
	 *  oldest ready job is not yet due   raise head to that time    (only if its version is unchanged)
	 *  a due job is left                 leave the row: it is paused, placed elsewhere or locked by another host
	 * ```
	 *
	 * The version check makes the repair safe against a job made ready at the same moment: that job's trigger bumps
	 * the version first, or waits for the repair to commit and then writes a fresh row.
	 */
	async #repair(tx: Tx, leaf: string, eligible: jobs.EligibleType): Promise<void> {
		for (const row of await rows(tx, hints.rows(this.namespace, leaf, eligible))) {
			const key = { leaf, definition: row.definition, finalizer: row.finalizer, fallback: fair.defaultLeaf };
			const { head, now } = (await one(tx, hints.oldest(this.namespace, key)))!;
			if (head === null) await exec(tx, hints.drop(this.namespace, key, row.version));
			else if (temporal.Instant.compare(head, now) > 0) {
				await exec(tx, hints.raise(this.namespace, key, row.version, head));
			}
		}
	}
	/**
	 * Whether every limited node still has room, checked under each node's row lock. Returns the new rate state of
	 * each rated node, to save once the claim succeeds, or `undefined` when a node is paused, full or rate limited.
	 */
	async #underLimits(tx: Tx, nodes: readonly string[], wait = true): Promise<AdvanceType[] | undefined> {
		const advances: AdvanceType[] = [];
		for (const path of nodes) {
			const row = await one(tx, partitions.lock(this.namespace, path, wait));
			// `nodes` lists only nodes with a saved row, so a missing row in a batch means another host holds it.
			if (row === undefined) {
				if (wait) continue;
				return;
			}
			if (row.paused) return;
			if (row.max_active !== null) {
				const { active } = (await one(
					tx,
					partitions.active(this.namespace, {
						path,
						below: `${path}${partition.separator}`,
						fallback: fair.defaultLeaf,
					}),
				))!;
				if (active >= row.max_active) return;
			}
			const tat = rated(row);
			if (tat === null) return;
			if (tat !== undefined) advances.push({ path, tat });
		}
		return advances;
	}
	/**
	 * Whether one job's constraint keys all have room, in sorted key order. Returns the rate state to save, the units
	 * to hold and each limited key's capacity, or `undefined` when a key is paused, full or rate limited.
	 *
	 * ```text
	 *  for key in keys (sorted):
	 *    row := read(key)                     no lock: pause and limit change only by an operator
	 *    paused?                              skip the job
	 *    rate?   lock(key), GCRA check        a rate is one saved instant, so rated keys take the row lock
	 *    max_active?  free(key, units)        lock free unit rows with SKIP LOCKED; too few means full
	 * ```
	 *
	 * Unit rows are locked, not counted, so 16 hosts claiming one 40-unit key lock 16 different rows instead of
	 * queuing on one. Units locked for a job that then turns out not to fit unlock when the transaction ends.
	 *
	 * A key with a `share` also limits each tenant, the first partition segment of the run (`owner`). The tenant's
	 * units are rows of a second key, the key and the tenant joined by U+001F, which no configured key can name
	 * because keys cannot hold control characters. The tenant's units are locked first, so a tenant at its share
	 * locks none of the pool's units:
	 *
	 * ```text
	 *  session:s1  max_active 8, share 3
	 *    session:s1␟org:a   units 0..2      org:a holds 3   → its next job waits; org:b still gets the other 5
	 *    session:s1         units 0..7
	 * ```
	 */
	async #underConstraints(
		tx: Tx,
		keys: readonly string[],
		demand: Readonly<Record<string, number>> | null,
		wait = true,
		owner: string = partition.encode(partition.defaultPartition),
		seeded: string[] = [],
	): Promise<AllowedType | undefined> {
		const allowed: AllowedType = { advances: [], holds: [], capacity: {} };
		for (const key of keys) {
			let row:
				| { paused: boolean; max_active: number | null; share: number | null; rate_milli: number | null }
				| undefined = await one(
					tx,
					constraints.read(this.namespace, [key]),
				);
			// A key without a row has no limit.
			if (row === undefined) continue;
			if (row.paused) return;
			if (row.rate_milli !== null) {
				const locked = await one(tx, constraints.lock(this.namespace, key, wait));
				// In a batch, another host holds the rated row: skip the job rather than wait.
				if (locked === undefined) return;
				if (locked.paused) return;
				const tat = rated(locked);
				if (tat === null) return;
				if (tat !== undefined) allowed.advances.push({ path: key, tat });
				row = locked;
			}
			if (row.max_active !== null) {
				const need = constraint.units(demand, key);
				if (need > row.max_active) return;
				if (row.share !== null) {
					if (need > row.share) return;
					const scoped = key + partition.separator + owner;
					const mine = await this.#units(tx, scoped, row.share, need, seeded);
					if (mine === undefined) return;
					allowed.holds.push({ key: scoped, slots: mine });
				}
				const slots = await this.#units(tx, key, row.max_active, need);
				if (slots === undefined) return;
				allowed.holds.push({ key, slots });
				allowed.capacity[key] = row.max_active;
			}
		}
		return allowed;
	}
	/**
	 * Lock `need` free units of `key`, or return `undefined` when fewer are free. Each round locks units that look
	 * free, then confirms them with a new snapshot (see `capacity.free`). A unit that a racing claim took is kept
	 * locked but skipped, and the next round looks past it. Three rounds cover a race on every unit of a round.
	 */
	async #units(
		tx: Tx,
		key: string,
		limit: number,
		need: number,
		seeded?: string[],
	): Promise<number[] | undefined> {
		// A tenant's unit rows are added on its first claim of the key. The store remembers the key and limit only after
		// the claim commits, so a rolled-back claim adds them again next time. The insert skips rows that exist, so a
		// restarted process repeats it without effect.
		const seed = `${key}\u0000${limit}`;
		if (seeded !== undefined && !this.#seeded.has(seed) && !seeded.includes(seed)) {
			await exec(tx, units.seed(this.namespace, key, limit)!);
			seeded.push(seed);
		}
		const confirmed: number[] = [];
		const seen: number[] = [];
		for (let round = 0; round < 3 && confirmed.length < need; round++) {
			const locked = (await rows(tx, units.free(this.namespace, key, limit, need - confirmed.length, seen)))
				.map((row) => row.slot);
			if (locked.length === 0) break;
			seen.push(...locked);
			for (const row of await rows(tx, units.confirm(this.namespace, key, locked))) confirmed.push(row.slot);
		}
		return confirmed.length < need ? undefined : confirmed;
	}
	/**
	 * Set or clear a shared limit key. `policy: null` removes every limit and unpauses the key. `revision` must match
	 * the key's current revision (0 for a key never configured); the new revision is returned.
	 *
	 * @example
	 * ```ts ignore
	 * // At most 2 attempts at once against one target host, and 1 start per second with no burst.
	 * await store.configureConstraint('host:example.com', { maxActive: 2, rate: { perSecond: 1, burst: 1 } }, {
	 * 	revision: 0,
	 * });
	 * ```
	 *
	 * @throws {ExecutionError} `control_conflict` when another operator changed the key first.
	 */
	/** See {@link StoreType.configureSweep}. */
	async configureSweep(
		sweep: { readonly every?: number; readonly ageMs?: number } | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }> {
		this.#assert();
		const value = fair.sweeping(sweep ?? {});
		const saved = await one(
			this.#database,
			settings.sweep(this.namespace, { ...value, revision: options.revision }),
		);
		if (saved === undefined) throw new ExecutionError('control_conflict');
		return Object.freeze({ revision: saved.revision });
	}
	async configureConstraint(
		key: string,
		policy: {
			readonly maxActive?: number;
			readonly share?: number;
			readonly rate?: constraint.RateType;
			readonly paused?: boolean;
		} | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }> {
		this.#assert();
		const [checked] = constraint.check([key]);
		if (
			policy?.maxActive !== undefined &&
			(!Number.isInteger(policy.maxActive) || policy.maxActive < 0 || policy.maxActive > maxUnitsPerKey)
		) {
			throw new constraint.ConstraintError(
				`maxActive is a whole number of units held at once, from 0 to ${maxUnitsPerKey}.`,
			);
		}
		if (policy?.share !== undefined) {
			if (policy.maxActive === undefined) {
				throw new constraint.ConstraintError('share limits units of maxActive, so it needs maxActive.');
			}
			if (!Number.isInteger(policy.share) || policy.share < 1 || policy.share > policy.maxActive) {
				throw new constraint.ConstraintError('share is a whole number of units from 1 to maxActive.');
			}
		}
		const rate = policy?.rate === undefined ? undefined : constraint.rate(policy.rate);
		return await this.#transaction(async (tx) => {
			const saved = await one(
				tx,
				constraints.configure(this.namespace, {
					key: checked!,
					maxActive: policy?.maxActive ?? null,
					share: policy?.share ?? null,
					rateMilli: rate?.milli ?? null,
					burst: rate?.burst ?? null,
					paused: policy?.paused ?? false,
					revision: options.revision,
				}),
			);
			if (saved === undefined) throw new ExecutionError('control_conflict');
			// One unit row per unit of the limit. A lowered limit keeps its upper rows unused; claims only take units
			// below `max_active`.
			const seeded = units.seed(this.namespace, checked!, policy?.maxActive ?? 0);
			if (seeded !== undefined) await exec(tx, seeded);
			return Object.freeze({ revision: saved.revision });
		});
	}
	/**
	 * Set a fairness node's weight and limits. `path` is band first, such as `['band:3', 'org:acme']`. A path that
	 * does not start with a band sets the same policy under every band. `revision` must match the node's current
	 * revision (0 for a node never configured); the new revision is returned.
	 *
	 * @throws {ExecutionError} `control_conflict` when another operator changed a node first.
	 */
	async configurePartition(
		path: readonly string[],
		policy: {
			readonly weight?: number;
			readonly maxActive?: number;
			readonly rate?: constraint.RateType;
			readonly paused?: boolean;
		} | null,
		options: { readonly revision: number },
	): Promise<{ readonly revision: number }> {
		this.#assert();
		const rate = policy?.rate === undefined ? undefined : constraint.rate(policy.rate);
		const banded = path[0]?.startsWith('band:') ?? false;
		if (banded) partition.priority(Number(path[0]!.slice(5)));
		const rest = banded ? path.slice(1) : path;
		// No setting may starve a priority band: a band takes only a bounded weight.
		if (banded && rest.length === 0 && policy !== null) partition.band(policy);
		// A band alone may be configured; any other node needs a valid partition below the band.
		if (rest.length > 0 || !banded) partition.check(rest);
		const targets = banded ? [path] : [1, 2, 3, 4, 5].map((band) => [`band:${band}`, ...path]);
		if (
			policy?.weight !== undefined && (!Number.isInteger(policy.weight) || policy.weight < 1 || policy.weight > 1e6)
		) {
			throw new partition.PartitionError('A weight is an integer from 1 to 1,000,000 milli-units.');
		}
		if (policy?.maxActive !== undefined && (!Number.isInteger(policy.maxActive) || policy.maxActive < 0)) {
			throw new partition.PartitionError('maxActive is a whole number of running attempts.');
		}
		return await this.#transaction(async (tx) => {
			let revision = options.revision + 1;
			for (const target of targets) {
				const saved = await one(
					tx,
					partitions.configure(this.namespace, {
						path: partition.encode(target),
						depth: target.length,
						weight: policy?.weight ?? null,
						maxActive: policy?.maxActive ?? null,
						rateMilli: rate?.milli ?? null,
						burst: rate?.burst ?? null,
						paused: policy?.paused ?? false,
						revision: options.revision,
					}),
				);
				if (saved === undefined) throw new ExecutionError('control_conflict');
				revision = saved.revision;
			}
			return Object.freeze({ revision });
		});
	}
	/**
	 * Take the first claimable job at one leaf. Exclude locked owners before the bounded scan, then take each job
	 * under its owner lock.
	 */
	async #claimAt(
		tx: Tx,
		host: HostType,
		eligible: jobs.EligibleType,
		leaf: string,
		wait: boolean,
		slots: number,
		local: UnitsType = noUnits,
		writes: Writes = new Writes(tx),
	): Promise<{ readonly job: JobType; readonly cost: number } | typeof empty | undefined> {
		const candidates = await rows(
			tx,
			jobs.candidates(this.namespace, { ...eligible, leaf: { key: leaf, fallback: fair.defaultLeaf } }),
		);
		if (candidates.length === 0) return empty;
		for (const candidate of candidates) {
			// The candidate query already holds this run's lock, so the job lock that follows keeps the run-then-job order
			// and both reads go out in one round trip.
			const [locked, job] = await pipe(
				tx,
				[
					() => one(tx, runs.run(this.namespace, candidate.run).for({ skipLocked: true })),
					() => one(tx, jobs.due(this.namespace, candidate.id)),
				] as const,
			);
			if (!locked) continue;
			const run = RunSchema.parse(locked);
			if (
				!job || !['waiting', 'ready', 'advancing', 'settling'].includes(run.state) ||
				(run.control.paused && !job.finalizer)
			) continue;
			// A job that names shared keys waits while any key is full, paused or rate limited. Another job at this
			// leaf may name other keys, so the scan goes on.
			const keys = (job.constraints ?? []) as readonly string[];
			const demand = job.demand as Readonly<Record<string, number>> | null;
			// A job that needs more of a host dimension than is free now waits for another host or a later claim.
			if (!fits(local, demand)) continue;
			const spent = keys.length === 0
				? { advances: [], holds: [], capacity: {} }
				: await this.#underConstraints(tx, keys, demand, wait, tenant(locked.partition as string), writes.seeded);
			if (spent === undefined) continue;
			const originPath = job.path.startsWith('cleanup:') ? job.path.slice(8) : job.path;
			// A job's admission fingerprint is its instruction's, or the run's own for a root activity. An activity run
			// has no instructions, and the locked run row already holds its fingerprint, so it needs no further read.
			const origin = locked.kind === 'activity'
				? undefined
				: await one(tx, history.instruction(this.namespace, run.id, originPath));
			const admission = origin?.fingerprint ?? locked.fingerprint;
			const rules = job.rules as AttemptType;
			const generation = job.generation + 1;
			const sequence = job.sequence + 1;
			use(local, demand);
			const cost = fair.dominant(demand, spent.capacity, slots, local.total);
			// The claim's writes need no result, so they join the batch's pending writes and go out with the next statement.
			await writes.add(
				jobs.claim(this.namespace, job.id, {
					charged: cost,
					generation,
					sequence,
					host: host.id,
					hostGeneration: host.generation,
					lease: run.policy.claims.leaseMs,
					deadline: rules.deadlineMs,
				}),
			);
			await writes.add(jobs.start(this.namespace, job.id, generation, sequence));
			for (const { path: key, tat } of spent.advances) {
				await writes.add(constraints.advance(this.namespace, key, tat));
			}
			for (const { key, slots: held } of spent.holds) {
				await writes.add(units.hold(this.namespace, key, held, { id: job.id, generation }));
			}
			return {
				cost,
				job: {
					claim: this.#claim(run, job.id, generation, sequence, host),
					ref: this.#ref(run),
					trace: run.trace,
					input: job.input as ReturnType<typeof encode>,
					// Preserve the activity-specific intersection, which can be narrower than its parent run.
					...(job.location == null ? {} : { location: placement.SelectionSchema.parse(job.location) }),
					policy: run.policy,
					definition: identity(job.definition as IdentityType),
					attempt: rules,
					path: job.path,
					fingerprint: admission,
					...(demand === null ? {} : { demand: Object.freeze({ ...demand }) }),
				},
			};
		}
	}
	/**
	 * Check that this attempt still has permission before any application row can change.
	 * Lock worker registration, run, then job. Cancellation and replacement wait for these locks.
	 * A permitted write may finish while holding them even if its lease time passes before commit.
	 * A later write with the old permission is rejected. Keep application row locks after this check.
	 */
	async #guard(tx: Tx, claim: Claim | undefined, activation = false): Promise<GuardType> {
		// Object identity proves that this view issued the claim; copied fields do not grant permission.
		if (!claim || !this.#claims.has(claim)) throw new ExecutionError('claim_binding');
		await this.#host(tx, { id: claim.hostId, generation: claim.hostGeneration });
		const run = await this.#run(tx, claim.runId, true);
		if (run.epoch !== claim.epoch || terminal.includes(run.state) || run.state === 'blocked') {
			throw new ExecutionError('stale_claim');
		}
		// A workflow activation owns the run itself. An activity attempt owns a separate job row.
		if (activation) {
			const valid = await one(
				tx,
				runs.activation(this.namespace, run.id, {
					generation: claim.generation,
					host: claim.hostId,
					hostGeneration: claim.hostGeneration,
				}),
			);
			if (!valid) throw new ExecutionError('stale_claim');
			return { run, job: undefined };
		}
		const job = await one(
			tx,
			jobs.guard(this.namespace, {
				job: claim.jobId,
				run: run.id,
				generation: claim.generation,
				host: claim.hostId,
				hostGeneration: claim.hostGeneration,
			}),
		);
		if (!job || (run.state === 'settling' && !job.finalizer)) throw new ExecutionError('stale_claim');
		return { run, job };
	}
	/**
	 * Extend a live activation or activity claim after checking its host and run.
	 * An activity keeps its original deadline: renewal extends permission to work,
	 * but does not grant more total time to finish the attempt.
	 */
	async renew(claim: Claim): Promise<void> {
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, claim, claim.jobId === claim.runId);
			if (claim.jobId === claim.runId) {
				await exec(tx, runs.extend(this.namespace, run.id, run.policy.claims.leaseMs));
			} else {
				await exec(tx, jobs.extend(this.namespace, claim.jobId, run.policy.claims.leaseMs));
			}
		});
	}
	/** Save the next runnable activity before its requesting transaction commits. No activity code runs here. */
	async #job(
		tx: Tx,
		run: RunType,
		path: string,
		definition: IdentityType,
		input: ReturnType<typeof encode>,
		rules: AttemptType,
		finalizer = false,
		selection?: placement.SelectionType,
		affinity?: EngineAffinityType,
		keys?: readonly string[],
		demand?: Readonly<Record<string, number>>,
	): Promise<string> {
		const id = crypto.randomUUID();
		await exec(
			tx,
			jobs.add({
				namespace: this.namespace,
				id,
				run: run.id,
				path,
				definition,
				input,
				rules,
				state: 'ready',
				budget: rules.maxAttempts,
				finalizer,
				location: placement.intersect(run.location, selection) ?? null,
				affinity: affinity ?? null,
				leaf: partition.leaf(run.priority, partition.decode(run.partition)),
				constraints: keys === undefined || keys.length === 0 ? null : constraint.check(keys),
				demand: demand === undefined || Object.keys(demand).length === 0
					? null
					: constraint.demand(constraint.check(keys ?? []), demand),
			}),
		);
		return id;
	}
	/**
	 * Return a completed step during replay, or save its requested work and waiting state together.
	 * A job cannot become visible without its instruction. A worker result cannot be lost to a later waiting update.
	 * The shared run lock orders those changes even when different containers advance and complete the work.
	 */
	async instruction(
		activation: ActivationType,
		intent: IntentType,
		options = { park: true },
	): Promise<OutcomeType | undefined> {
		return await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			const found = await one(tx, history.instruction(this.namespace, run.id, intent.path));
			if (found) {
				if (found.fingerprint !== intent.fingerprint) throw new ExecutionError('replay_conflict');
				if (found.outcome !== null) return OutcomeSchema.parse(found.outcome);
				if (options.park) await exec(tx, runs.rest(this.namespace, run.id, 'waiting'));
				return;
			}
			const rule = run.policy.workflows.find((entry) =>
				address(entry.definition) === address(this.#ref(run).definition)
			);
			const count = (await one(tx, history.count(this.namespace, run.id)))!.count;
			if (rule && count >= rule.maxInstructions) throw new ExecutionError('instruction_limit');
			let bytes = new TextEncoder().encode(JSON.stringify(intent)).byteLength;
			const used = (await one(tx, shared.history(this.namespace, run.id)))!.bytes;
			if (used + bytes > run.policy.limits.historyBytes) throw new ExecutionError('history_limit');
			// A sleep's due time comes from the database clock; other timers carry a saved ISO time.
			const due = intent.type === 'sleep' ? iso((await one(tx, shared.later(intent.delay!)))!.at) : intent.due;
			let job: string | null = null;
			let child: string | null = null;
			let outcome: OutcomeType | null = null;
			if (intent.type === 'defer') {
				if (!intent.cleanup || !['activity', 'child-workflow'].includes(intent.cleanup.type)) {
					throw new ExecutionError('cleanup_binding');
				}
				if (!rule?.requires.includes('workflow.cleanup')) throw new ExecutionError('cleanup_policy');
				await exec(
					tx,
					cleanups.defer({
						namespace: this.namespace,
						run: run.id,
						path: intent.path,
						scope: intent.parent ?? null,
						request: encode(intent.cleanup, run.policy.limits.historyBytes),
					}),
				);
				outcome = { type: 'success', value: encode(undefined, run.policy.limits.resultBytes) };
			} else if (intent.type === 'activity') {
				const rules = run.policy.activities.find((entry) => address(entry.definition) === address(intent.definition!));
				if (!rules) throw new ExecutionError('definition_policy');
				job = await this.#job(
					tx,
					run,
					intent.path,
					intent.definition!,
					intent.input!,
					rules,
					false,
					intent.location,
					intent.affinity,
					intent.constraints,
					intent.demand,
				);
			} else if (intent.type === 'child-workflow') {
				const ref = await this.#accept(
					tx,
					{
						definition: intent.definition!,
						location: intent.location,
						input: intent.input!,
						policy: run.policy,
						scope: run.scope,
						key: `child:${run.id}:${intent.path}`,
					},
					run,
					'child',
					intent.cancellation,
				);
				child = ref.id;
				if (intent.discard) outcome = { type: 'success', value: encode(undefined, run.policy.limits.resultBytes) };
			} else if (intent.type === 'wait-event') {
				const other = await one(tx, history.waiting(this.namespace, run.id, intent.event!, intent.eventKey!));
				if (other) throw new ExecutionError('event_wait_conflict');
				const delivered = await one(
					tx,
					history.received(
						this.namespace,
						run.id,
						intent.event!,
						intent.eventKey!,
						intent.due === undefined ? undefined : temporal.Instant.from(intent.due),
					),
				);
				if (delivered) {
					outcome = {
						type: 'success',
						value: encode(
							{ type: 'received', value: decode(delivered.value as ReturnType<typeof encode>) },
							run.policy.limits.resultBytes,
						),
					};
				} else if (
					intent.due !== undefined && (await one(tx, shared.due(temporal.Instant.from(intent.due))))!.due
				) outcome = { type: 'success', value: encode({ type: 'timeout' }, run.policy.limits.resultBytes) };
			} else if (intent.type !== 'control') {
				if ((await one(tx, shared.due(temporal.Instant.from(due!))))!.due) {
					outcome = { type: 'success', value: encode(due, run.policy.limits.resultBytes) };
				}
			}
			if (outcome !== null) bytes += new TextEncoder().encode(JSON.stringify(outcome)).byteLength;
			if (used + bytes > run.policy.limits.historyBytes) throw new ExecutionError('history_limit');
			await exec(
				tx,
				history.add({
					namespace: this.namespace,
					run: run.id,
					path: intent.path,
					fingerprint: intent.fingerprint,
					type: intent.type,
					job,
					child,
					due: due === undefined ? null : temporal.Instant.from(due),
					discard: intent.discard ?? false,
					outcome,
					bytes,
					event: intent.event ?? null,
					event_key: intent.eventKey ?? null,
					parent: intent.parent ?? null,
					branches: intent.branches === undefined ? null : [...intent.branches],
				}),
			);
			if (outcome !== null) return outcome;
			if (options.park) await exec(tx, runs.rest(this.namespace, run.id, 'waiting'));
		});
	}
	/** No completion can fall between the final check and the saved waiting state. */
	async park(activation: ActivationType, pending: readonly string[]): Promise<void> {
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			if (pending.length === 0) throw new ExecutionError('empty_wait');
			const scopes = pending.filter((path) => path.startsWith('@cleanup:')).map((path) => path.slice(9));
			const ordinary = pending.filter((path) => !path.startsWith('@cleanup:'));
			const completed = ordinary.length ? await rows(tx, history.outcomes(this.namespace, run.id, ordinary)) : [];
			if (completed.length !== new Set(ordinary).size) throw new ExecutionError('replay_conflict');
			let cleanupReady = false;
			for (const scope of scopes) {
				if (!await one(tx, cleanups.unfinished(this.namespace, run.id, scope))) cleanupReady = true;
			}
			const woken = cleanupReady || completed.some((step) => step.outcome !== null);
			await exec(tx, runs.rest(this.namespace, run.id, woken ? 'ready' : 'waiting'));
		});
	}
	/** A removed nested step must block replay just like a removed root step. */
	async verify(activation: ActivationType, parent: string, instructions: number): Promise<void> {
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			const nested = (await one(tx, history.count(this.namespace, run.id, parent)))!.count;
			if (nested !== instructions) throw new ExecutionError('replay_conflict');
		});
	}

	/** Winner selection and permission revocation share the parent run lock with activity writes. */
	async choose(activation: ActivationType, path: string, key: string): Promise<string> {
		return await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			const entry = await one(tx, history.race(this.namespace, run.id, path));
			if (!entry || !Array.isArray(entry.branches) || !entry.branches.includes(key)) {
				throw new ExecutionError('race_binding');
			}
			if (entry.outcome !== null) {
				const saved = OutcomeSchema.parse(entry.outcome);
				if (saved.type !== 'success') throw new ExecutionError('race_binding');
				return decode(saved.value) as string;
			}
			const outcome: OutcomeType = { type: 'cancelled', reason: 'Another race branch finished.' };
			for (const loser of entry.branches as string[]) {
				if (loser === key) continue;
				const prefix = `${path}/${encodeURIComponent(loser)}/`;
				await exec(tx, jobs.revokeAttempts(this.namespace, run.id, { prefix }));
				await exec(tx, jobs.revoke(this.namespace, run.id, { prefix }, outcome));
				const abandoned = await rows(tx, history.abandoned(this.namespace, run.id, prefix));
				for (const step of abandoned) {
					if (!await this.#record(tx, run, step.path, outcome)) throw new ExecutionError('history_limit');
				}
			}
			if (!await this.#record(tx, run, path, { type: 'success', value: encode(key, run.policy.limits.resultBytes) })) {
				throw new ExecutionError('history_limit');
			}
			return key;
		});
	}

	/** Save a bounded continuation and finish this segment's cleanup before publishing its successor. */
	async continue(activation: ActivationType, request: ContinuationType, instructions: number): Promise<void> {
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			await continuation.request(on(tx), { namespace: this.namespace, run, request, instructions });
			await this.#settle(tx, await this.#run(tx, run.id));
		});
	}
	/** Verify the complete root instruction count before freezing the workflow intended exit. */
	async finish(activation: ActivationType, outcome: OutcomeType, instructions: number): Promise<void> {
		await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			const roots = (await one(tx, history.count(this.namespace, run.id, null)))!.count;
			if (roots !== instructions) throw new ExecutionError('replay_conflict');
			await this.#exit(tx, run, OutcomeSchema.parse(outcome));
		});
	}
	/**
	 * Freeze the intended outcome, revoke ordinary sibling attempts, then admit durable cleanup and
	 * finalization.
	 */
	async #exit(tx: Tx, run: RunType, outcome: OutcomeType): Promise<void> {
		await exec(tx, runs.settle(this.namespace, run.id, outcome));
		// A terminal parent no longer permits ordinary siblings to write. Retain their attempts as cancellation evidence.
		const cancelled: OutcomeType = { type: 'cancelled', reason: 'The parent workflow finished.' };
		await exec(tx, jobs.revokeAttempts(this.namespace, run.id, { ordinary: true }));
		await exec(tx, jobs.revoke(this.namespace, run.id, { ordinary: true }, cancelled));

		await this.#settle(tx, { ...run, outcome });
	}
	/** Run saved cleanup first, then the configured exit activity. Keep the original outcome unchanged. */
	async #settle(tx: Tx, run: RunType): Promise<void> {
		if (!await this.#cleanupNext(tx, run)) return;
		if (run.continuation !== null) {
			await continuation.rollover(on(tx), { namespace: this.namespace, run });
			return;
		}
		const outcome = run.outcome!;
		const finalizer = run.policy.finalizers.find((entry) =>
			entry.roots.some((root) => address(root) === address(this.#ref(run).definition))
		);
		if (finalizer) {
			if (await one(tx, jobs.at(this.namespace, run.id, 'finalizer'))) return;
			await this.#job(
				tx,
				run,
				'finalizer',
				finalizer.activity,
				encode({
					run: {
						id: run.id,
						scope: run.scope,
						definition: this.#ref(run).definition,
						input: decode(run.input as ReturnType<typeof encode>),
					},
					exit: outcome,
				}, run.policy.limits.inputBytes + run.policy.limits.resultBytes + 8192),
				{ ...finalizer, recovery: 'retry', requires: ['postgres.transactions', 'postgres.receipts'] },
				true,
			);
		} else await exec(tx, runs.close(this.namespace, run.id, terminalState(outcome)));
		// Recovery finds waiting parents through saved indexed rows. Do not lock a parent while holding its child lock.
	}
	/** Close a branch without closing the run. Registrations are durable before this method can start them. */
	async cleanupScope(activation: ActivationType, parent: string): Promise<boolean> {
		return await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, activation.claim, true);
			return await this.#cleanupNext(tx, run, parent);
		});
	}
	/** Start one cleanup at a time in reverse registration order within the selected scope. */
	async #cleanupNext(tx: Tx, run: RunType, scope?: string): Promise<boolean> {
		const rows_ = await rows(tx, cleanups.queue(this.namespace, run.id, scope));
		if (!rows_.length) return true;
		// An already-running cleanup keeps its position even if another branch registered later.
		if (rows_.some((row) => row.state === 'running')) return false;
		const next = rows_[0]!;
		if (next.state === 'failed') return false;
		const request = decode(next.request as ReturnType<typeof encode>) as IntentType;
		let job: string | null = null;
		let child: string | null = null;
		if (request.type === 'activity') {
			const rules = run.policy.activities.find((entry) => address(entry.definition) === address(request.definition!));
			if (!rules) throw new ExecutionError('cleanup_binding');
			job = await this.#job(
				tx,
				run,
				`cleanup:${next.path}`,
				request.definition!,
				request.input!,
				rules,
				true,
				request.location,
				request.affinity,
				request.constraints,
				request.demand,
			);
		} else {
			const reference = await this.#accept(
				tx,
				{
					definition: request.definition!,
					location: request.location,
					input: request.input!,
					policy: run.policy,
					scope: run.scope,
					key: `cleanup:${run.id}:${next.path}`,
				},
				run,
				'child',
				'independent',
			);
			child = reference.id;
		}
		await exec(tx, cleanups.start(this.namespace, run.id, next.path, { job, child }));
		return false;
	}
	/** Cleanup failure blocks inspection without replacing the intended business outcome. */
	async #cleanupDone(
		tx: Tx,
		run: RunType,
		path: string,
		scope: string | null,
		outcome: OutcomeType,
	): Promise<void> {
		await exec(
			tx,
			cleanups.end(this.namespace, run.id, path, outcome.type === 'success' ? 'completed' : 'failed', outcome),
		);
		if (outcome.type !== 'success') {
			await exec(tx, runs.block(this.namespace, run.id, 'cleanup_exhausted'));
			return;
		}
		if (run.outcome !== null || run.continuation !== null) await this.#settle(tx, run);
		else {
			await this.#cleanupNext(tx, run, scope ?? undefined);
			await exec(tx, runs.wake(this.namespace, run.id, false));
		}
	}
	/** Persist a blocking reason only while this activation still holds the live claim. */
	async block(activation: ActivationType, reason: string): Promise<void> {
		await this.#transaction(async (tx) => {
			await this.#guard(tx, activation.claim, true);
			await exec(tx, runs.block(this.namespace, activation.ref.id, reason, true));
		});
	}
	/** Validate live permission and persist the attempt result plus its next action in the same transaction. */
	async complete(
		job: JobType,
		outcome: OutcomeType,
		disposition: 'transient' | 'permanent' | 'unknown',
	): Promise<void> {
		const issued = job.claim === undefined ? undefined : this.#claims.get(job.claim);
		let held: { readonly definition: unknown; readonly ms: number } | undefined;
		await this.#transaction(async (tx) => {
			const { run, job: current } = await this.#guard(tx, job.claim);
			if (issued !== undefined) {
				held = { definition: current!.definition, ms: Math.max(0, performance.now() - issued) };
				await this.#correct(tx, current!, held.ms);
			}
			await this.#outcome(tx, run, current!, OutcomeSchema.parse(outcome), disposition);
		});
		if (held !== undefined) await this.#observe(held.definition, held.ms);
	}
	/**
	 * Add a settled attempt's held time to its definition's saved average, after the settle commits, and keep the new
	 * average for this view's next corrections. Every host settles the same definitions, so the row is a hot row: as
	 * its own statement outside the settle transaction it is locked only for that statement. The average is advice,
	 * so a failed update loses one sample and the settle that committed still stands.
	 */
	async #observe(definition: unknown, heldMs: number): Promise<void> {
		try {
			const row = await one(this.#database, timings.observe(this.namespace, definition, heldMs));
			if (row !== undefined) this.#averages.set(JSON.stringify(definition), row.average);
		} catch {
			// The settle already committed; a lost sample only slows how fast the average learns.
		}
	}
	/**
	 * Correct the claim charge of a settled attempt by the time it held, as the in-memory scheduler does at settle:
	 *
	 * ```text
	 * settle(job, held)       in the settle transaction
	 *   correction       clamp(round(charged * held / average - charged), 1 - charged, 8 * charged)
	 *   partitions       pass += div(scale * correction, weight)     on the path's saved rows, never below 0
	 * after commit            its own statement
	 *   timings upsert   average := 0.8 * average + 0.2 * held      (the new average is kept for the next settle)
	 * ```
	 *
	 * `average` is the one this view last saw for the definition. Before this view settles one attempt of a
	 * definition it has none, so that first settle corrects nothing.
	 *
	 * A job that held longer than its definition's attempts usually do moves its tenant's pass further, so the tenant
	 * waits longer for its next turn; a short one gets part of its charge back. The bound keeps one settle from moving a
	 * pass far, so no tenant is ever shut out, and nothing running is stopped. A correction of 0, which is the common
	 * case, writes no fairness row. Held time is measured by this host, from claim to settle.
	 */
	async #correct(tx: Tx, job: JobRow, heldMs: number): Promise<void> {
		if (!this.#correction.correct) return;
		const correction = fair.correction(
			job.charged,
			heldMs,
			this.#averages.get(JSON.stringify(job.definition)),
			this.#correction.floorMs,
		);
		if (correction === 0) return;
		await exec(
			tx,
			partitions.correct(this.namespace, fair.path(job.leaf ?? fair.defaultLeaf), fair.scale * correction),
		);
	}
	/**
	 * The run lock serializes history accounting. Accepted job evidence survives even when replay history
	 * has no room.
	 */
	async #record(tx: Tx, run: RunType, path: string, outcome: OutcomeType): Promise<boolean> {
		const bytes = new TextEncoder().encode(JSON.stringify(outcome)).byteLength;
		const used = (await one(tx, shared.history(this.namespace, run.id)))!.bytes;
		if (used + bytes > run.policy.limits.historyBytes) {
			await exec(tx, runs.block(this.namespace, run.id, 'history_limit', true));
			return false;
		}
		await exec(tx, history.record(this.namespace, run.id, path, outcome, bytes));
		return true;
	}
	/**
	 * Completion and wake use the same run lock as admission. No waiting transition can overwrite an
	 * accepted wake.
	 */
	async #outcome(
		tx: Tx,
		run: RunType,
		job: JobRow,
		outcome: OutcomeType,
		disposition: 'transient' | 'permanent' | 'unknown',
	): Promise<void> {
		const rules = job.rules as AttemptType;
		await exec(tx, jobs.settle(this.namespace, job.id, job.generation, outcome.type, outcome));
		if (outcome.type !== 'success' && disposition === 'unknown') {
			await exec(tx, jobs.block(this.namespace, job.id, outcome));
			await exec(tx, runs.block(this.namespace, run.id, 'reconciliation'));
			return;
		}
		if (
			outcome.type !== 'success' && disposition === 'transient' && rules.retry === 'transient' &&
			job.sequence < job.budget
		) {
			const delay = Math.min(rules.delay.maximumMs, rules.delay.initialMs * 2 ** Math.min(30, job.sequence - 1));
			await exec(tx, jobs.retry(this.namespace, job.id, outcome, delay));
			return;
		}
		await exec(tx, jobs.finish(this.namespace, job.id, outcome.type === 'success' ? 'completed' : 'failed', outcome));
		const cleanup = await one(tx, cleanups.of(this.namespace, run.id, job.id));
		if (cleanup) {
			await this.#cleanupDone(tx, run, cleanup.path, cleanup.scope, outcome);
			return;
		}
		if (job.finalizer) {
			if (outcome.type !== 'success') {
				await exec(tx, runs.block(this.namespace, run.id, 'finalizer_exhausted'));
				return;
			}
			await exec(tx, runs.close(this.namespace, run.id, terminalState(run.outcome!)));
			return;
		}
		if (run.kind === 'activity') {
			await this.#exit(tx, run, outcome);
			return;
		}
		if (!await this.#record(tx, run, job.path, outcome)) return;
		await exec(tx, runs.wake(this.namespace, run.id));
	}
	/**
	 * Rebuild progress from saved rows after process loss. A live JS timer or notification is never required.
	 * First expire abandoned attempts, then wake workflow advances, due timers, and child waits.
	 * Retry only activities whose saved rules allow repetition; otherwise retain a blocked result for inspection.
	 */
	async recover(limit: number): Promise<void> {
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
			throw new RangeError('Recovery limit must be 1..1000.');
		}
		// Filter inactive owners before the limit so retained history cannot starve live recovery.
		// Recheck each candidate while holding its run and job locks.
		const expired = await rows(this.#database, jobs.lostClaims(this.namespace, limit));
		for (const candidate of expired) {
			await this.#transaction(async (tx) => {
				const run = await this.#run(tx, candidate.run, true);
				const job = await one(tx, jobs.lostClaim(this.namespace, candidate.id));
				if (!job || !['ready', 'waiting', 'advancing', 'settling'].includes(run.state)) return;
				const rules = job.rules as AttemptType;
				await this.#outcome(tx, run, job, {
					type: 'fault',
					code: 'abandoned',
					message: 'Attempt lost its execution authority.',
				}, rules.recovery === 'retry' ? 'transient' : 'unknown');
				await exec(tx, jobs.abandon(this.namespace, job.id, job.generation));
			});
		}
		await this.#transaction(async (tx) => {
			for (const run of await rows(tx, maintenance.expired(this.namespace, limit))) {
				await exec(tx, runs.rest(this.namespace, run.id, 'ready'));
			}
		});
		const waits = await rows(this.#database, history.wakeable(this.namespace, limit));
		for (const wait of waits) {
			await this.#transaction(async (tx) => {
				const run = await this.#run(tx, wait.run, true);
				if (!['waiting', 'ready', 'advancing'].includes(run.state)) return;
				const entry = await one(tx, history.pending(this.namespace, run.id, wait.path));
				if (!entry) return;
				let outcome: OutcomeType;
				if (entry.child) {
					const child = await this.#run(tx, entry.child);
					if (!terminal.includes(child.state) || !child.outcome) return;
					outcome = child.outcome;
				} else {outcome = {
						type: 'success',
						value: encode(
							entry.type === 'wait-event' ? { type: 'timeout' } : iso(entry.due!),
							run.policy.limits.resultBytes,
						),
					};}
				if (!await this.#record(tx, run, entry.path, outcome)) return;
				await exec(tx, runs.wake(this.namespace, run.id));
			});
		}
		// Child cleanup has its own run. Observe it without holding child and parent locks together.
		const finished = await rows(this.#database, cleanups.finished(this.namespace, limit));
		for (const cleanup of finished) {
			await this.#transaction(async (tx) => {
				const run = await this.#run(tx, cleanup.run, true);
				if (!['ready', 'waiting', 'advancing', 'settling'].includes(run.state)) return;
				if ((await one(tx, cleanups.state(this.namespace, run.id, cleanup.path)))?.state !== 'running') return;
				const child = await this.#run(tx, cleanup.child!);
				if (child.state === 'blocked') {
					// The child owns its repair budget. Leave the parent waiting, with a diagnostic reason.
					if (run.reason !== 'cleanup_child_blocked') {
						await exec(tx, runs.note(this.namespace, run.id, 'cleanup_child_blocked'));
					}
					return;
				}
				// A child can be repaired between discovery and this read; wait for its new terminal result.
				if (!terminal.includes(child.state) || child.outcome === null) return;
				await this.#cleanupDone(tx, run, cleanup.path, cleanup.scope, child.outcome!);
			});
		}
		const children = await rows(this.#database, maintenance.orphans(this.namespace, limit));
		for (const child of children) await this.cancel(this.#ref(RunSchema.parse(child)), 'Parent cancelled.');
	}
	/** Pause future admissions without revoking already granted execution permission. */
	pause(ref: ReferenceType, options: ControlOptions): Promise<ControlType> {
		return this.#control(ref, options, true);
	}
	/** Resume future admissions; blocked repair requirements remain unchanged. */
	resume(ref: ReferenceType, options: ControlOptions): Promise<ControlType> {
		return this.#control(ref, options, false);
	}
	/**
	 * Compare the inspected revision under the run lock and save operator attribution with an actual
	 * pause/resume change.
	 */
	async #control(ref: ReferenceType, input: ControlOptions, paused: boolean): Promise<ControlType> {
		this.#reference(ref);
		const options = ControlOptionsSchema.parse(input);
		return await this.#transaction(async (tx) => {
			const run = await this.#run(tx, ref.id, true);
			this.#matches(run, ref);
			if (run.control.revision !== options.revision) throw new ExecutionError('control_conflict');
			if (run.outcome !== null || terminal.includes(run.state)) throw new ExecutionError('control_closed');
			if (run.control.paused === paused) return run.control;
			const revision = run.control.revision + 1;
			await exec(tx, runs.control(this.namespace, run.id, paused, revision));
			await exec(
				tx,
				cleanups.decide({
					namespace: this.namespace,
					id: crypto.randomUUID(),
					run: run.id,
					epoch: run.epoch,
					actor: options.actor,
					reason: options.reason,
					action: paused ? 'pause' : 'resume',
				}),
			);
			return { paused, revision };
		});
	}
	/** Preserve every member until the whole terminal family has outlived all promised retention windows. */
	async prune(options: { readonly limit: number }): Promise<PruneResult> {
		if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 1000) {
			throw new RangeError('Pruning limit must be 1..1000 total rows.');
		}
		return await this.#transaction(async (tx) => {
			let deleted = 0, removedRuns = 0, families = 0;
			// Bound discovery as well as deletions; a family can resume across many small maintenance calls.
			for (let examined = 0; examined < 32 && deleted < options.limit; examined++) {
				const root = await one(tx, maintenance.family(this.namespace));
				if (!root) break;
				// Delete referencing rows before their jobs and runs.
				for (const table of maintenance.order) {
					if (deleted === options.limit) break;
					deleted +=
						(await rows(tx, maintenance.purge(table, this.namespace, root.id, options.limit - deleted))).length;
				}
				if (deleted === options.limit) break;
				// The root remains discoverable until every other family run has been removed.
				const removed = await rows(tx, maintenance.prune(this.namespace, root.id, options.limit - deleted));
				deleted += removed.length;
				removedRuns += removed.length;
				if (removed.some((row) => row.id === root.id)) families++;
			}
			const remaining = (await one(tx, maintenance.more(this.namespace)))!;
			return { deleted, runs: removedRuns, families, more: remaining.more };
		});
	}
	/**
	 * Record a cancellation request only while the run can still change its intended outcome. Already
	 * settling or continued work reports too_late.
	 */
	async cancel(ref: ReferenceType, reason: string): Promise<'requested' | 'too_late'> {
		this.#reference(ref);
		return await this.#transaction(async (tx) => {
			const run = await this.#run(tx, ref.id, true);
			this.#matches(run, ref);
			if (
				run.state === 'settling' || terminal.includes(run.state) || run.outcome !== null || run.continuation !== null
			) return 'too_late';
			const outcome: OutcomeType = { type: 'cancelled', reason: reason.slice(0, 2048) };
			await exec(tx, jobs.cancelAttempts(this.namespace, run.id, outcome));
			await exec(tx, jobs.cancel(this.namespace, run.id, outcome));
			await this.#exit(tx, run, outcome);
			return 'requested';
		});
	}
	/**
	 * Grant bounded extra attempts at an inspected recovery epoch; preserve pinned history limits and
	 * evidence that needs reconciliation.
	 */
	async repair(
		ref: ReferenceType,
		options: { readonly actor: string; readonly reason: string; readonly epoch: number; readonly attempts: number },
	): Promise<void> {
		this.#reference(ref);
		if (
			!options.actor.trim() || options.actor.length > 256 || !options.reason.trim() || options.reason.length > 2048 ||
			!Number.isSafeInteger(options.attempts) ||
			options.attempts < 1 || options.attempts > 1000
		) throw new ExecutionError('repair_input');
		await this.#transaction(async (tx) => {
			const run = await this.#run(tx, ref.id, true);
			this.#matches(run, ref);
			if (run.state !== 'blocked' || run.epoch !== options.epoch) throw new ExecutionError('repair_conflict');
			if (run.reason === 'history_limit' || run.reason === 'continuation_limit') {
				throw new ExecutionError('repair_policy', 'A pinned execution bound cannot be increased by granting attempts.');
			}
			if (await one(tx, cleanups.failedChild(this.namespace, run.id))) {
				throw new ExecutionError(
					'repair_policy',
					'A terminal failed child cleanup needs explicit reconciliation; granting local attempts cannot replace it.',
				);
			}
			const job = (await rows(tx, jobs.repairable(this.namespace, run.id)))[0];
			await exec(
				tx,
				cleanups.decide({
					namespace: this.namespace,
					id: crypto.randomUUID(),
					run: run.id,
					epoch: run.epoch + 1,
					actor: options.actor,
					reason: options.reason,
					action: 'repair',
				}),
			);
			if (job) await exec(tx, jobs.restart(this.namespace, job.id, options.attempts));
			const state = job?.finalizer && (run.outcome !== null || run.continuation !== null)
				? 'settling'
				: job
				? 'waiting'
				: 'ready';
			await exec(tx, runs.repair(this.namespace, run.id, state));
		});
	}
	/** Validate current attempt permission before looking up a committed write result for retry reconciliation. */
	async getReceipt<Input, Value>(
		claim: Claim | undefined,
		options: WriteOptions<Input, Value>,
	): Promise<ReceiptType<Value> | undefined> {
		return await this.#transaction(async (tx) => {
			await this.#guard(tx, claim);
			const prior = await this.#receipt(tx, claim!, options);
			if (prior !== undefined) this.#instrument.notice('postgres.workflow.receipt.reused', { job_id: claim?.jobId });
			return prior;
		});
	}
	/**
	 * Read the saved result for this job and write key.
	 * A matching key is not enough: the input and contract must also match.
	 * When saving again, `expected` checks that the result did not change either.
	 * Reject a conflict before returning a value through the application decoder.
	 */
	async #receipt<Input, Value>(
		tx: Tx,
		claim: Claim,
		options: WriteOptions<Input, Value>,
		expected?: ReturnType<typeof encode>,
	): Promise<ReceiptType<Value> | undefined> {
		if (!options.key.trim() || options.key.length > 512) throw new ExecutionError('receipt_key');
		const digest = await fingerprint(options.input);
		const saved = await one(tx, cleanups.receipt(this.namespace, claim.jobId, options.key));
		if (!saved) return;
		if (saved.fingerprint !== digest || saved.contract !== (options.contract ?? options.key)) {
			throw new ExecutionError('receipt_conflict');
		}
		const wire = decode(saved.value as ReturnType<typeof encode>);
		// Check the persisted representation and budget before applying its application decoder.
		encode(wire, 16_777_216);
		if (expected !== undefined && await fingerprint(wire) !== await fingerprint(decode(expected))) {
			throw new ExecutionError('receipt_conflict');
		}
		return Object.freeze({ value: await codec.read(options.result, wire) });
	}
	/**
	 * Record the duration and outcome of a guarded write, including rollback on failure.
	 * Telemetry observes the write; the transaction remains the source of its result.
	 */
	async transaction<Input, Value>(
		claim: Claim | undefined,
		options: WriteOptions<Input, Value>,
		callback: (tx: Tx, receipt: Receipt<Value>) => Promise<ReceiptType<Value>>,
	): Promise<ReceiptType<Value>> {
		codec.output(options.result);
		return await this.#instrument.span(
			'postgres.workflow.write',
			{ job_id: claim?.jobId },
			() => this.#write(claim, options, callback),
		);
	}

	/**
	 * Keep the application write and its receipt in one transaction.
	 * First lock and check the claim. Then run the callback and finish every receipt
	 * operation it started. Only a receipt issued here may be returned for commit.
	 * A receipt operation that fails makes the write fail even if the callback caught it.
	 */
	async #write<Input, Value>(
		claim: Claim | undefined,
		options: WriteOptions<Input, Value>,
		callback: (tx: Tx, receipt: Receipt<Value>) => Promise<ReceiptType<Value>>,
	): Promise<ReceiptType<Value>> {
		return await this.#transaction(async (tx) => {
			const { run } = await this.#guard(tx, claim);
			const write = { ...options, input: decode(encode(options.input, run.policy.limits.inputBytes)) };
			// Track issued objects, not matching shapes: a caller cannot fabricate proof of a saved write.
			const receipts = new WeakSet<ReceiptType<Value>>();
			let active = true;
			let pending = Promise.resolve();
			let failed: { readonly reason: unknown } | undefined;
			/**
			 * Queue receipt operations on this transaction's single connection.
			 * Keep the first failure so a later operation cannot hide it. The queue tail
			 * settles without rejecting; the callback exit checks that saved failure.
			 * Once the callback exits, reject new operations but finish those already queued.
			 */
			const admit = <Result>(operation: () => Promise<Result>): Promise<Result> => {
				if (!active) return Promise.reject(new ExecutionError('receipt_closed'));
				const result = pending.then(() => {
					if (failed !== undefined) throw failed.reason;
					return operation();
				});
				pending = result.then(() => {}, (reason) => {
					failed ??= { reason };
				});
				return result;
			};
			const receipt: Receipt<Value> = Object.freeze({
				get: () =>
					admit(async () => {
						const prior = await this.#receipt(tx, claim!, write);
						if (prior !== undefined) {
							this.#instrument.notice('postgres.workflow.receipt.reused', { job_id: claim?.jobId });
							receipts.add(prior);
						}
						return prior;
					}),
				save: (input: Value) =>
					admit(async () => {
						const wire = await codec.write(write.result, input);
						const encoded = encode(wire, run.policy.limits.resultBytes);
						const previous = await this.#receipt(tx, claim!, write, encoded);
						if (previous !== undefined) {
							receipts.add(previous);
							return previous;
						}
						await exec(
							tx,
							cleanups.save({
								namespace: this.namespace,
								job: claim!.jobId,
								key: write.key,
								contract: write.contract ?? write.key,
								fingerprint: await fingerprint(write.input),
								value: encoded,
							}),
						);
						const saved = Object.freeze({ value: await codec.read(write.result, decode(encoded)) });
						receipts.add(saved);
						return saved;
					}),
			});
			let result: ReceiptType<Value>;
			try {
				result = await callback(tx, receipt);
			} finally {
				// Close admission before waiting, so retained receipt methods cannot extend the transaction.
				active = false;
				// Encoders and decoders are allowed to suspend. Even a dropped save()
				// promise must finish while this exact transaction still owns its SQL.
				await pending;
			}
			if (failed !== undefined) throw failed.reason;
			// Only get() or save() on this receipt can supply the callback result.
			if (!receipts.has(result)) throw new ExecutionError('receipt_return');
			return result;
		});
	}
}

/** The terminal run state an intended outcome ends in. */
function terminalState(outcome: OutcomeType): 'completed' | 'cancelled' | 'failed' {
	return outcome.type === 'success' ? 'completed' : outcome.type === 'cancelled' ? 'cancelled' : 'failed';
}

/**
 * Count the finite follow-up work promised by a root command before accepting that command.
 * Add each permitted child's worst-case descendants. For alternative successors, use the largest cost per category.
 * This reserves enough space for already promised work even when new root commands fill their own queue limit.
 * Reject cycles because an unbounded promise cannot fit a finite reservation.
 */
function reserve(
	policy: PolicyType,
	definition: IdentityType,
	ancestors = new Set<string>(),
): { successors: number; children: number; finalizers: number } {
	const key = address(definition);
	if (ancestors.has(key)) throw new ExecutionError('reservation_cycle');
	const next = new Set(ancestors).add(key);
	const result = {
		successors: 0,
		children: 0,
		finalizers: policy.finalizers.some((entry) => entry.roots.some((root) => address(root) === key)) ||
				policy.workflows.some((entry) =>
					address(entry.definition) === key && entry.requires.includes('workflow.cleanup')
				)
			? 1
			: 0,
	};
	const children = policy.workflows.find((entry) => address(entry.definition) === key)?.children ?? [];
	for (const child of children) {
		const cost = reserve(policy, child.definition, next);
		result.children += child.maximum * (1 + cost.children);
		result.successors += child.maximum * cost.successors;
		result.finalizers += child.maximum * cost.finalizers;
	}
	const successor = policy.successors.find((entry) => address(entry.from) === key);
	if (successor) {
		const choices = successor.choices.map((choice) => reserve(policy, choice, next));
		result.successors += successor.maximum * (1 + Math.max(...choices.map((entry) => entry.successors)));
		result.children += successor.maximum * Math.max(...choices.map((entry) => entry.children));
		result.finalizers += successor.maximum * Math.max(...choices.map((entry) => entry.finalizers));
	}
	return ancestors.size === 0 ? continuation.reservation(policy, definition, result) : result;
}
