/**
 * Standard usage meters.
 *
 * Every product measures the same things about work: CPU time, peak memory, storage and network bytes, wall time
 * and time spent waiting in a queue. Defining them once keeps their names, units and value kinds the same in every
 * product, so billing and analytics can read them without a per-product mapping. Products add their own meters
 * beside these.
 *
 * | Meter | Unit | Value | Aggregation |
 * | --- | --- | --- | --- |
 * | `usage.cpu.user` | `ns` | integer | sum |
 * | `usage.cpu.system` | `ns` | integer | sum |
 * | `usage.cpu.throttled` | `ns` | integer | sum |
 * | `usage.memory.peak` | `byte` | integer | max |
 * | `usage.io.read`, `usage.io.write` | `byte` | integer | sum |
 * | `usage.net.rx`, `usage.net.tx` | `byte` | integer | sum |
 * | `usage.wall` | `ns` | integer | sum |
 * | `usage.queue.wait` | `ns` | integer | histogram |
 *
 * `record()` takes the delta that `@kaiju-ind/runtime/usage` returns and records one reading per available
 * counter. A counter that the host could not read is skipped, never recorded as zero.
 *
 * ```text
 *  runtime/usage.measure(work) ──► UsageDelta ──► standard.record(ctx, delta, { key }) ──► 8 readings
 *                                                    (counters marked 'unavailable' are skipped)
 * ```
 *
 * @module
 */
import type { EffectContext, EffectOccurrence } from '../mod.ts';
import { catalog, compose, define, record as recordMeter } from './mod.ts';
import type { EffectDefinition } from '../types.ts';
import type { AttributeValues, MeterCatalog, MeterDefinition } from './types.ts';

const integer = (id: string, unit: string, aggregation: string, description: string): MeterDefinition =>
	define({ id, unit, aggregation, value: 'integer', description });

/** Short names of the standard usage meters. */
export type StandardName =
	| 'cpuUser'
	| 'cpuSystem'
	| 'cpuThrottled'
	| 'memoryPeak'
	| 'ioRead'
	| 'ioWrite'
	| 'netRx'
	| 'netTx'
	| 'wall'
	| 'queueWait';

/** The standard usage meters, by short name. */
export const meters: MeterCatalog<Readonly<Record<StandardName, MeterDefinition>>> = catalog('usage', {
	cpuUser: integer('usage.cpu.user', 'ns', 'sum', 'CPU time in user mode.'),
	cpuSystem: integer('usage.cpu.system', 'ns', 'sum', 'CPU time in kernel mode.'),
	cpuThrottled: integer('usage.cpu.throttled', 'ns', 'sum', 'Time a cgroup was held back by its CPU limit.'),
	memoryPeak: integer('usage.memory.peak', 'byte', 'max', 'Highest resident memory.'),
	ioRead: integer('usage.io.read', 'byte', 'sum', 'Bytes read from storage.'),
	ioWrite: integer('usage.io.write', 'byte', 'sum', 'Bytes written to storage.'),
	netRx: integer('usage.net.rx', 'byte', 'sum', 'Network bytes received.'),
	netTx: integer('usage.net.tx', 'byte', 'sum', 'Network bytes sent.'),
	wall: integer('usage.wall', 'ns', 'sum', 'Wall-clock time.'),
	queueWait: integer('usage.queue.wait', 'ns', 'histogram', 'Time from admission to the start of an attempt.'),
});

/** A counter as `@kaiju-ind/runtime/usage` reports it. */
type CounterType = bigint | 'unavailable';

/** The usage delta shape this module reads. It matches `UsageDeltaType` of `@kaiju-ind/runtime/usage`. */
export interface UsageDeltaInput {
	/** Wall time of the measured interval, in nanoseconds. */
	readonly wallNs: bigint;
	/** CPU time during the interval. */
	readonly cpu: { readonly userNs: CounterType; readonly systemNs: CounterType; readonly throttledNs: CounterType };
	/** Highest memory seen. */
	readonly memory: { readonly peakBytes: CounterType };
	/** Storage bytes during the interval. */
	readonly io: { readonly readBytes: CounterType; readonly writeBytes: CounterType };
	/** Network bytes during the interval. */
	readonly net: { readonly rxBytes: CounterType; readonly txBytes: CounterType };
}

/** Options of `record()`. */
export interface UsageRecordOptions {
	/** Stable key of the measured work, such as an attempt id. Each reading's key is `<key>:<meter id>`. */
	readonly key: string;
	/** Attributes added to every reading. */
	readonly attributes?: AttributeValues;
}

/**
 * Record the standard usage meters from one usage delta. Counters marked `'unavailable'` are skipped. The context
 * must declare the effects of `meters` (see `effects()`).
 *
 * @returns The accepted occurrences, in meter order.
 */
export async function record(
	ctx: EffectContext,
	delta: UsageDeltaInput,
	options: UsageRecordOptions,
): Promise<readonly EffectOccurrence[]> {
	const readings: [MeterDefinition, CounterType][] = [
		[meters.cpuUser, delta.cpu.userNs],
		[meters.cpuSystem, delta.cpu.systemNs],
		[meters.cpuThrottled, delta.cpu.throttledNs],
		[meters.memoryPeak, delta.memory.peakBytes],
		[meters.ioRead, delta.io.readBytes],
		[meters.ioWrite, delta.io.writeBytes],
		[meters.netRx, delta.net.rxBytes],
		[meters.netTx, delta.net.txBytes],
		[meters.wall, delta.wallNs],
	];
	const accepted: EffectOccurrence[] = [];
	for (const [definition, value] of readings) {
		if (value === 'unavailable') continue;
		accepted.push(
			await recordMeter(ctx, definition, value, {
				key: `${options.key}:${definition.id}`,
				...(options.attributes === undefined ? {} : { attributes: options.attributes }),
			}),
		);
	}
	return accepted;
}

/** Record the time one attempt waited between admission and start, in nanoseconds. */
export async function wait(
	ctx: EffectContext,
	waitedNs: bigint | number,
	options: UsageRecordOptions,
): Promise<EffectOccurrence> {
	return await recordMeter(ctx, meters.queueWait, waitedNs, {
		key: `${options.key}:${meters.queueWait.id}`,
		...(options.attributes === undefined ? {} : { attributes: options.attributes }),
	});
}

/** The effect definitions of every standard meter, for a context's `effects` list. */
export function effects(): readonly EffectDefinition[] {
	return compose<MeterDefinition>(meters).map((entry) => entry.effect);
}
