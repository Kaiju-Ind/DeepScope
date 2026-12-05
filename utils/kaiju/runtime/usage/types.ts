/** Public types of `@kaiju-ind/runtime/usage`. This entry starts no work. @module */

/** A counter that the host could not read. The reason stays explicit instead of becoming zero. */
export type Unavailable = 'unavailable';

/** An exact counter, or `'unavailable'` when the host does not expose it. */
export type CounterType = bigint | Unavailable;

/** What to read: one process (default: this process) or the cgroup this process runs in. */
export type UsageTargetType = { readonly pid: number } | { readonly cgroup: true };

/** One reading of resource counters. Every counter is an exact integer or `'unavailable'`. */
export interface UsageType {
	/** When the counters were read, as an RFC 3339 instant in UTC. */
	readonly at: string;
	/** Whether the counters describe one process or a whole cgroup. */
	readonly scope: 'process' | 'cgroup';
	/** CPU time in nanoseconds. Process CPU time comes from clock ticks, so its step is 10 ms on most hosts. */
	readonly cpu: { readonly userNs: CounterType; readonly systemNs: CounterType; readonly throttledNs: CounterType };
	/** Memory in bytes. `peakBytes` is the highest value the kernel recorded so far. */
	readonly memory: {
		readonly rssBytes: CounterType;
		readonly peakBytes: CounterType;
		readonly currentBytes: CounterType;
	};
	/** Bytes read from and written to storage devices. */
	readonly io: { readonly readBytes: CounterType; readonly writeBytes: CounterType };
	/**
	 * Network bytes of the network namespace, without loopback. Exact for a pod or a sandboxed child with its own
	 * namespace; it includes other processes that share the namespace.
	 */
	readonly net: { readonly rxBytes: CounterType; readonly txBytes: CounterType; readonly scope: 'namespace' };
	/** Pressure stall averages over 10 seconds, in percent, when cgroup v2 pressure files exist. */
	readonly pressure?: { readonly cpuSomeAvg10: number; readonly memorySomeAvg10: number; readonly ioSomeAvg10: number };
}

/** Difference between two readings of the same target. A counter that went backwards is `'unavailable'`. */
export interface UsageDeltaType {
	/** Start of the measured interval. */
	readonly from: string;
	/** End of the measured interval. */
	readonly to: string;
	/** Wall time between the two readings, in nanoseconds. */
	readonly wallNs: bigint;
	/** CPU time spent during the interval. */
	readonly cpu: { readonly userNs: CounterType; readonly systemNs: CounterType; readonly throttledNs: CounterType };
	/** Highest memory seen: the later peak, or the highest sample when `measure()` sampled. */
	readonly memory: { readonly peakBytes: CounterType };
	/** Storage bytes during the interval. */
	readonly io: { readonly readBytes: CounterType; readonly writeBytes: CounterType };
	/** Network bytes during the interval. */
	readonly net: { readonly rxBytes: CounterType; readonly txBytes: CounterType };
}

/** Options shared by the readers. */
export interface ReadOptions {
	/**
	 * Folder that stands in for `/`, so tests can read captured files. The readers open `<root>/proc/...` and
	 * `<root>/sys/fs/cgroup/...`. Default `/`.
	 */
	readonly root?: string;
	/** Clock ticks per second for `/proc/<pid>/stat`. Default 100, the Linux value on x86-64 and arm64. */
	readonly ticksPerSecond?: number;
}
