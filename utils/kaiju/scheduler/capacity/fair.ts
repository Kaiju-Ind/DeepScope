/**
 * Fair in-process admission: the same atomic leases as `capacity.create`, but waiting requests are served by tenant
 * in fair order instead of one FIFO line.
 *
 * A FIFO pool lets one tenant's large request at the head block every smaller request behind it, even requests of
 * other tenants that would fit now. A fair pool keeps one FIFO line per tenant and serves the tenant that has used the
 * least so far, measured in its **dominant share**: the largest fraction of any one dimension a lease holds.
 *
 * ```text
 *  pool { browsers: 4, uploads: 8 }
 *    tenant a   [ {browsers 3} {browsers 1} ]     pass 750   head does not fit now -> skipped
 *    tenant b   [ {uploads 1} ]                   pass 125   head fits -> served first
 *  release -> drain: lowest pass whose head fits, then the next, until no head fits
 * ```
 *
 * Skipping a head that does not fit can starve a large request while small ones keep arriving. **Reserve after
 * waiting** bounds that wait: once the oldest waiter has waited `reserveAfterMs`, the pool serves nothing else until
 * that request fits. Freed units then collect for it instead of going to younger requests.
 *
 * ```text
 *  t=0     a asks {browsers 4}   2 free -> waits; b's {browsers 1} requests keep fitting and are served
 *  t=1000  a waited reserveAfterMs -> reserved: b's next requests wait
 *  later   two leases end, 4 free -> a is served, then b again
 * ```
 *
 * Weights are data. Every tenant starts with weight 1, and {@link weight} changes it at run time. A weight changes how
 * fast a tenant's pass grows, so a heavier tenant gets more turns; no weight stops a tenant. Nothing preempts a lease:
 * fairness only decides who gets units as leases end.
 *
 * @example
 * ```ts
 * import * as capacity from '@kaiju-ind/scheduler/capacity';
 * const pool = capacity.fair.create({ browsers: 2 }, { reserveAfterMs: 500 });
 * const lease = await capacity.fair.acquire(pool, { browsers: 1 }, { tenant: 'org:a' });
 * try {
 *   console.log(JSON.stringify(capacity.fair.snapshot(pool).available));
 * } finally {
 *   lease.release();
 * }
 * ```
 *
 * @module
 */
import * as cost from '../fair/cost.ts';
import { AdmissionWaitLimitError, assertPossible, normalize, signalFor } from './admission.ts';
import type { AdmissionCancellation, AdmissionLease, AdmissionLimits, AdmissionRequest } from './types.ts';

/** A fair pool. Create one with {@link create}; a structurally similar object has no counters. */
export interface FairAdmission {
	/** Total units of each dimension. */
	readonly limits: AdmissionLimits;
}

/** Options of {@link create}. */
export interface FairOptionsType {
	/** Clock in milliseconds. Defaults to `performance.now`. */
	readonly now?: () => number;
	/** Most requests waiting at once, across every tenant. Defaults to 1,000; 0 disables waiting. */
	readonly maximumPending?: number;
	/**
	 * Milliseconds after which the oldest waiter reserves the pool: nothing else is served until it fits. Defaults to
	 * 1,000. `Infinity` never reserves.
	 */
	readonly reserveAfterMs?: number;
}

/** Who asks for a lease. Requests of one tenant are served in arrival order. */
export interface FairScopeType {
	/** Tenant key, such as `org:acme`. Any non-empty string. */
	readonly tenant: string;
}

/** A read-only view of a fair pool. */
export interface FairSnapshotType {
	readonly capacity: AdmissionLimits;
	readonly available: AdmissionLimits;
	/** Waiting requests across every tenant. */
	readonly queuedRequests: number;
	/** Milliseconds the oldest waiter has waited, when one waits. */
	readonly oldestWaitMs?: number;
	/** The tenant whose oldest request holds the pool's reservation, when one does. */
	readonly reservedFor?: string;
	/** Tenants with a pass or a weight, in tenant order. */
	readonly tenants: readonly Readonly<{ tenant: string; weight: number; pass: number; queued: number }>[];
}

interface Waiter {
	readonly tenant: Tenant;
	readonly request: AdmissionRequest;
	readonly resolve: (lease: AdmissionLease) => void;
	readonly reject: (error: unknown) => void;
	readonly signal: AbortSignal | undefined;
	readonly queuedAt: number;
	removeAbortListener: (() => void) | undefined;
	settled: boolean;
}

interface Tenant {
	readonly key: string;
	weight: number;
	/** Cost units used so far, divided by the weight. Lowest pass is served first. */
	pass: number;
	readonly queue: Waiter[];
}

interface State {
	readonly available: Map<string, number>;
	readonly tenants: Map<string, Tenant>;
	readonly now: () => number;
	readonly maximumPending: number;
	readonly reserveAfterMs: number;
	pending: number;
	/** Start pass of the last lease served. */
	virtual: number;
}

const states = new WeakMap<FairAdmission, State>();

/** Most tenants a pool remembers. Idle tenants past this are forgotten, oldest pass first. */
export const maxTenants = 10_000;

/**
 * Create a fair pool with the given total units.
 *
 * @throws {RangeError} When `maximumPending` is not a non-negative safe integer or `reserveAfterMs` is negative.
 */
export function create(limits: AdmissionLimits, options: FairOptionsType = {}): FairAdmission {
	const maximumPending = options.maximumPending ?? 1000;
	if (!Number.isSafeInteger(maximumPending) || maximumPending < 0) {
		throw new RangeError('Admission maximumPending must be a non-negative safe integer.');
	}
	const reserveAfterMs = options.reserveAfterMs ?? 1000;
	if (typeof reserveAfterMs !== 'number' || Number.isNaN(reserveAfterMs) || reserveAfterMs < 0) {
		throw new RangeError('Admission reserveAfterMs must be a non-negative number of milliseconds.');
	}
	if (options.now !== undefined && typeof options.now !== 'function') {
		throw new TypeError('Admission now must be a function.');
	}
	const normalized = normalize(limits, 'capacity limit');
	const pool: FairAdmission = Object.freeze({ limits: normalized });
	states.set(pool, {
		available: new Map(Object.entries(normalized)),
		tenants: new Map(),
		now: options.now ?? (() => performance.now()),
		maximumPending,
		reserveAfterMs,
		pending: 0,
		virtual: 0,
	});
	return pool;
}

/**
 * Set a tenant's weight, a number from 0.001 to 1,000,000. A tenant with weight 2 gets about twice the units of a
 * tenant with weight 1 while both wait. The change applies from the tenant's next lease.
 *
 * @throws {RangeError} When the weight is out of range.
 */
export function weight(pool: FairAdmission, tenant: string, value: number): void {
	if (typeof value !== 'number' || !(value >= 0.001 && value <= 1_000_000)) {
		throw new RangeError('A tenant weight is a number from 0.001 to 1,000,000.');
	}
	tenantFor(stateFor(pool), tenant).weight = value;
}

/**
 * Reserve every requested unit atomically, or wait for a fair turn. Cancellation before the lease rejects with the
 * signal's reason and reserves nothing.
 *
 * @throws {RangeError} When a dimension is unknown or larger than its total, the tenant is empty, or the pool already
 *   holds `maximumPending` waiters ({@link AdmissionWaitLimitError}).
 */
export async function acquire(
	pool: FairAdmission,
	request: AdmissionRequest,
	scope: FairScopeType,
	cancellation?: AdmissionCancellation,
): Promise<AdmissionLease> {
	const state = stateFor(pool);
	const normalized = normalize(request, 'capacity request');
	assertPossible(pool, normalized);
	const signal = signalFor(cancellation);
	signal?.throwIfAborted();
	const tenant = tenantFor(state, scope.tenant);
	// Nobody waits and the request fits: no turn to take from anyone.
	if (state.pending === 0 && fits(state, normalized)) return lease(pool, state, tenant, normalized);
	if (state.pending >= state.maximumPending) throw new AdmissionWaitLimitError(state.maximumPending);
	return await new Promise<AdmissionLease>((resolve, reject) => {
		const waiter: Waiter = {
			tenant,
			request: normalized,
			resolve,
			reject,
			signal,
			queuedAt: state.now(),
			removeAbortListener: undefined,
			settled: false,
		};
		if (signal !== undefined) {
			const abort = () => drop(pool, state, waiter, signal.reason);
			signal.addEventListener('abort', abort, { once: true });
			waiter.removeAbortListener = () => signal.removeEventListener('abort', abort);
		}
		tenant.queue.push(waiter);
		state.pending++;
		if (signal?.aborted) drop(pool, state, waiter, signal.reason);
		else drain(pool, state);
	});
}

/** Return totals, free units, waiters, the reservation and each tenant's pass and weight. */
export function snapshot(pool: FairAdmission): FairSnapshotType {
	const state = stateFor(pool);
	const oldest = oldestWaiter(state);
	const now = state.now();
	const reserved = oldest !== undefined && now - oldest.queuedAt >= state.reserveAfterMs ? oldest : undefined;
	return Object.freeze({
		capacity: pool.limits,
		available: Object.freeze(Object.fromEntries(state.available)),
		queuedRequests: state.pending,
		...(oldest === undefined ? {} : { oldestWaitMs: Math.max(0, now - oldest.queuedAt) }),
		...(reserved === undefined ? {} : { reservedFor: reserved.tenant.key }),
		tenants: Object.freeze(
			[...state.tenants.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((tenant) =>
				Object.freeze({ tenant: tenant.key, weight: tenant.weight, pass: tenant.pass, queued: tenant.queue.length })
			),
		),
	});
}

/**
 * Serve waiters until none fits. A reservation, when the oldest waiter has one, serves only that waiter. Otherwise
 * the tenant with the lowest pass whose head fits is served, so a head that does not fit blocks only its own tenant.
 */
function drain(pool: FairAdmission, state: State): void {
	while (state.pending > 0) {
		const oldest = oldestWaiter(state)!;
		if (state.now() - oldest.queuedAt >= state.reserveAfterMs) {
			// Reserved: freed units collect for the oldest request instead of going to younger ones.
			if (!fits(state, oldest.request)) return;
			grant(pool, state, oldest);
			continue;
		}
		let chosen: Waiter | undefined;
		for (const tenant of state.tenants.values()) {
			const head = tenant.queue[0];
			if (head === undefined || !fits(state, head.request)) continue;
			if (
				chosen === undefined || tenant.pass < chosen.tenant.pass ||
				(tenant.pass === chosen.tenant.pass && head.queuedAt < chosen.queuedAt)
			) chosen = head;
		}
		if (chosen === undefined) return;
		grant(pool, state, chosen);
	}
}

/** Take a waiter off its tenant's line and give it a lease. */
function grant(pool: FairAdmission, state: State, waiter: Waiter): void {
	waiter.tenant.queue.shift();
	state.pending--;
	settle(waiter, () => waiter.resolve(lease(pool, state, waiter.tenant, waiter.request)));
}

/**
 * Reserve units for a tenant and charge its pass. A lease starts at the larger of the tenant's pass and the pool's
 * virtual time, the start of the last lease served, so a tenant that comes back after idling cannot spend saved-up
 * turns in a burst (start-time fair queueing).
 */
function lease(pool: FairAdmission, state: State, tenant: Tenant, request: AdmissionRequest): AdmissionLease {
	const start = Math.max(tenant.pass, state.virtual);
	state.virtual = start;
	tenant.pass = start + cost.of(request, pool.limits) / tenant.weight;
	for (const [name, amount] of Object.entries(request)) {
		state.available.set(name, (state.available.get(name) ?? 0) - amount);
	}
	let released = false;
	const release = () => {
		if (released) return;
		released = true;
		for (const [name, amount] of Object.entries(request)) {
			state.available.set(name, (state.available.get(name) ?? 0) + amount);
		}
		drain(pool, state);
	};
	return Object.freeze({ request, release, [Symbol.asyncDispose]: async () => release() });
}

/** Remove a cancelled waiter and let others take its turn. */
function drop(pool: FairAdmission, state: State, waiter: Waiter, reason: unknown): void {
	if (waiter.settled) return;
	const index = waiter.tenant.queue.indexOf(waiter);
	if (index >= 0) {
		waiter.tenant.queue.splice(index, 1);
		state.pending--;
	}
	settle(waiter, () => waiter.reject(reason));
	drain(pool, state);
}

/** Settle once, detaching cancellation before user code runs. */
function settle(waiter: Waiter, action: () => void): void {
	if (waiter.settled) return;
	waiter.settled = true;
	waiter.removeAbortListener?.();
	action();
}

/** The waiter that arrived first, across tenants: each line is FIFO, so it is one of the heads. */
function oldestWaiter(state: State): Waiter | undefined {
	let oldest: Waiter | undefined;
	for (const tenant of state.tenants.values()) {
		const head = tenant.queue[0];
		if (head !== undefined && (oldest === undefined || head.queuedAt < oldest.queuedAt)) oldest = head;
	}
	return oldest;
}

function fits(state: State, request: AdmissionRequest): boolean {
	for (const [name, amount] of Object.entries(request)) if ((state.available.get(name) ?? 0) < amount) return false;
	return true;
}

/** The tenant's record, created at weight 1. A full pool forgets its idle tenant with the lowest pass. */
function tenantFor(state: State, key: string): Tenant {
	if (typeof key !== 'string' || key.length === 0) throw new RangeError('A tenant is a non-empty string.');
	let tenant = state.tenants.get(key);
	if (tenant !== undefined) return tenant;
	if (state.tenants.size >= maxTenants) {
		let idle: Tenant | undefined;
		for (const other of state.tenants.values()) {
			if (other.queue.length === 0 && other.weight === 1 && (idle === undefined || other.pass < idle.pass)) {
				idle = other;
			}
		}
		if (idle !== undefined) state.tenants.delete(idle.key);
	}
	state.tenants.set(key, tenant = { key, weight: 1, pass: 0, queue: [] });
	return tenant;
}

function stateFor(pool: FairAdmission): State {
	const state = states.get(pool);
	if (state === undefined) throw new TypeError('Fair admission value was not created by capacity.fair.create.');
	return state;
}
