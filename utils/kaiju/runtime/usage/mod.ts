/**
 * Read how much CPU, memory, storage and network a process or a cgroup used.
 *
 * Billing and capacity planning need exact numbers: CPU nanoseconds, peak bytes, bytes sent. This module reads
 * them from Linux `/proc` and cgroup v2 files. A counter the host does not expose is `'unavailable'`, never a
 * silent zero, so a missing number cannot look like free work.
 *
 * ```text
 *  read() ── /proc/<pid>/{stat,status,io,net/dev} ──► UsageType { scope: 'process' }
 *         └─ /sys/fs/cgroup/<path>/{cpu.stat,memory.*,io.stat,*.pressure} ──► UsageType { scope: 'cgroup' }
 *
 *  measure(fn) = read() ─► fn() while sample() tracks peak memory ─► read() ─► delta()
 * ```
 *
 * Deno needs `--allow-read=/proc,/sys/fs/cgroup`. Other hosts return `'unavailable'` counters.
 *
 * @example
 * ```ts
 * import * as usage from '@kaiju-ind/runtime/usage';
 * const { value, usage: used } = await usage.measure(async () => JSON.stringify({ ok: true }));
 * console.log(value, used.cpu.userNs);
 * ```
 *
 * @module
 */
import { readFile } from 'node:fs/promises';
import * as cgroups from './cgroup.ts';
import * as proc from './proc.ts';
import type { CounterType, ReadOptions, UsageDeltaType, UsageTargetType, UsageType } from './types.ts';

const unavailable = 'unavailable' as const;

/**
 * Read the counters of a process (default: this process) or of this process's cgroup.
 *
 * @param target `{ pid }` for one process, `{ cgroup: true }` for the current cgroup. Default: this process.
 * @param options `root` for captured test files, `ticksPerSecond` for unusual kernels.
 */
export async function read(target?: UsageTargetType, options: ReadOptions = {}): Promise<UsageType> {
	const root = (options.root ?? '/').replace(/\/$/u, '');
	const at = new Date().toISOString();
	if (target !== undefined && 'cgroup' in target) return await readCgroup(root, at);
	const pid = target === undefined ? 'self' : String(target.pid);
	const base = `${root}/proc/${pid}`;
	const [statText, statusText, ioText, netText] = await Promise.all(
		['stat', 'status', 'io', 'net/dev'].map((name) => text(`${base}/${name}`)),
	);
	const times = statText === undefined
		? { userNs: unavailable, systemNs: unavailable }
		: proc.stat(statText, options.ticksPerSecond);
	const memory = statusText === undefined ? { rssBytes: unavailable, peakBytes: unavailable } : proc.status(statusText);
	return {
		at,
		scope: 'process',
		cpu: { ...times, throttledNs: unavailable },
		memory: { ...memory, currentBytes: memory.rssBytes },
		io: ioText === undefined ? { readBytes: unavailable, writeBytes: unavailable } : proc.io(ioText),
		net: {
			...(netText === undefined ? { rxBytes: unavailable, txBytes: unavailable } : proc.net(netText)),
			scope: 'namespace',
		},
	};
}

/**
 * Difference `b - a` of two readings of the same target. A counter that went backwards, for example after a
 * restart, becomes `'unavailable'`.
 */
export function delta(a: UsageType, b: UsageType): UsageDeltaType {
	return {
		from: a.at,
		to: b.at,
		wallNs: BigInt(Math.max(0, Date.parse(b.at) - Date.parse(a.at))) * 1_000_000n,
		cpu: {
			userNs: minus(a.cpu.userNs, b.cpu.userNs),
			systemNs: minus(a.cpu.systemNs, b.cpu.systemNs),
			throttledNs: minus(a.cpu.throttledNs, b.cpu.throttledNs),
		},
		memory: { peakBytes: highest(a.memory.peakBytes, b.memory.peakBytes) },
		io: { readBytes: minus(a.io.readBytes, b.io.readBytes), writeBytes: minus(a.io.writeBytes, b.io.writeBytes) },
		net: { rxBytes: minus(a.net.rxBytes, b.net.rxBytes), txBytes: minus(a.net.txBytes, b.net.txBytes) },
	};
}

/** Options of `sample()` and `measure()`. */
export interface SampleOptions extends ReadOptions {
	/** Time between readings, in milliseconds. Default 250. */
	readonly intervalMs?: number;
	/** Stop sampling when this signal aborts. */
	readonly signal?: AbortSignal;
}

/** Read the target on an interval until the signal aborts. The first reading is immediate. */
export async function* sample(target?: UsageTargetType, options: SampleOptions = {}): AsyncGenerator<UsageType> {
	const interval = options.intervalMs ?? 250;
	if (!Number.isFinite(interval) || interval <= 0) throw new RangeError('intervalMs must be a positive number.');
	while (options.signal?.aborted !== true) {
		yield await read(target, options);
		await new Promise<void>((resolve) => {
			const timer = setTimeout(done, interval);
			options.signal?.addEventListener('abort', done, { once: true });
			function done() {
				clearTimeout(timer);
				options.signal?.removeEventListener('abort', done);
				resolve();
			}
		});
	}
}

/**
 * Run `fn` and return its value with the usage of `target` over the call. Memory is sampled while `fn` runs, so
 * the peak covers short spikes on hosts whose kernel does not record a peak.
 */
export async function measure<T>(
	fn: () => Promise<T>,
	target?: UsageTargetType,
	options: SampleOptions = {},
): Promise<{ readonly value: T; readonly usage: UsageDeltaType }> {
	const before = await read(target, options);
	const stop = new AbortController();
	let peak: CounterType = before.memory.peakBytes;
	const sampler = (async () => {
		for await (const reading of sample(target, { ...options, signal: stop.signal })) {
			peak = highest(peak, highest(reading.memory.peakBytes, reading.memory.currentBytes));
		}
	})();
	try {
		const value = await fn();
		return { value, usage: finish(await read(target, options)) };
	} finally {
		stop.abort();
		await sampler;
	}
	function finish(after: UsageType): UsageDeltaType {
		const result = delta(before, after);
		return { ...result, memory: { peakBytes: highest(peak, result.memory.peakBytes) } };
	}
}

async function readCgroup(root: string, at: string): Promise<UsageType> {
	const membership = await text(`${root}/proc/self/cgroup`);
	const relative = membership === undefined ? undefined : cgroups.path(membership);
	const base = relative === undefined ? undefined : `${root}/sys/fs/cgroup${relative === '/' ? '' : relative}`;
	const files = [
		'cpu.stat',
		'memory.current',
		'memory.peak',
		'io.stat',
		'cpu.pressure',
		'memory.pressure',
		'io.pressure',
	];
	const [cpuText, current, peak, ioText, cpuPressure, memoryPressure, ioPressure] = base === undefined
		? files.map(() => undefined)
		: await Promise.all(files.map((name) => text(`${base}/${name}`)));
	const pressure = [cgroups.pressure(cpuPressure), cgroups.pressure(memoryPressure), cgroups.pressure(ioPressure)];
	const currentBytes = cgroups.integer(current);
	return {
		at,
		scope: 'cgroup',
		cpu: cpuText === undefined
			? { userNs: unavailable, systemNs: unavailable, throttledNs: unavailable }
			: cgroups.cpu(cpuText),
		memory: { rssBytes: currentBytes, peakBytes: cgroups.integer(peak), currentBytes },
		io: ioText === undefined ? { readBytes: unavailable, writeBytes: unavailable } : cgroups.io(ioText),
		net: { rxBytes: unavailable, txBytes: unavailable, scope: 'namespace' },
		...(pressure.every((value) => value !== undefined)
			? { pressure: { cpuSomeAvg10: pressure[0]!, memorySomeAvg10: pressure[1]!, ioSomeAvg10: pressure[2]! } }
			: {}),
	};
}

async function text(path: string): Promise<string | undefined> {
	try {
		return await readFile(path, 'utf8');
	} catch {
		// Missing files and denied permissions both mean the counter is unavailable here.
		return undefined;
	}
}

function minus(a: CounterType, b: CounterType): CounterType {
	return a === unavailable || b === unavailable || b < a ? unavailable : b - a;
}

function highest(a: CounterType, b: CounterType): CounterType {
	if (a === unavailable) return b;
	if (b === unavailable) return a;
	return a > b ? a : b;
}

export type { CounterType, ReadOptions, Unavailable, UsageDeltaType, UsageTargetType, UsageType } from './types.ts';
