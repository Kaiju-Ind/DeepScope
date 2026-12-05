/**
 * Parsers for cgroup v2 files. Each parser takes file text and returns exact counters. They do no I/O.
 *
 * A host with only cgroup v1 has none of these files; the reader then reports every cgroup counter as
 * `'unavailable'`.
 *
 * @module
 */
import type { CounterType } from './types.ts';

/** Find the cgroup v2 path of a process from `/proc/<pid>/cgroup` (the `0::/path` line). */
export function path(text: string): string | undefined {
	const line = text.split('\n').find((entry) => entry.startsWith('0::'));
	return line === undefined ? undefined : line.slice(3).trim();
}

/** Read user, system and throttled CPU time from `cpu.stat`, in nanoseconds. */
export function cpu(text: string): { userNs: CounterType; systemNs: CounterType; throttledNs: CounterType } {
	const micro = (name: string): CounterType => {
		const value = key(text, name);
		return value === 'unavailable' ? value : value * 1000n;
	};
	return { userNs: micro('user_usec'), systemNs: micro('system_usec'), throttledNs: micro('throttled_usec') };
}

/** Read one integer file such as `memory.current` or `memory.peak`. */
export function integer(text: string | undefined): CounterType {
	const value = text?.trim();
	return value !== undefined && /^\d+$/u.test(value) ? BigInt(value) : 'unavailable';
}

/** Sum `rbytes` and `wbytes` over every device line of `io.stat`. */
export function io(text: string): { readBytes: CounterType; writeBytes: CounterType } {
	let read = 0n;
	let write = 0n;
	let found = false;
	for (const line of text.split('\n')) {
		const r = /\brbytes=(\d+)/u.exec(line);
		const w = /\bwbytes=(\d+)/u.exec(line);
		if (r === null || w === null) continue;
		read += BigInt(r[1]!);
		write += BigInt(w[1]!);
		found = true;
	}
	return found ? { readBytes: read, writeBytes: write } : { readBytes: 'unavailable', writeBytes: 'unavailable' };
}

/** Read the `some avg10` value of a pressure file such as `cpu.pressure`, in percent. */
export function pressure(text: string | undefined): number | undefined {
	const match = text === undefined ? null : /^some\b.*\bavg10=(\d+(?:\.\d+)?)/mu.exec(text);
	return match === null ? undefined : Number(match[1]);
}

function key(text: string, name: string): CounterType {
	const match = new RegExp(`^${name}\\s+(\\d+)$`, 'mu').exec(text);
	return match === null ? 'unavailable' : BigInt(match[1]!);
}
