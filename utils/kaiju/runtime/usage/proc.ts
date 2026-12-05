/**
 * Parsers for Linux `/proc` files. Each parser takes file text and returns exact counters. They do no I/O, so
 * tests feed them captured files.
 *
 * @module
 */
import type { CounterType } from './types.ts';

const nanosecondsPerSecond = 1_000_000_000n;

/**
 * Read user and system CPU time from `/proc/<pid>/stat`.
 *
 * The command name (field 2) can contain spaces and parentheses, so fields are counted after the last `)`.
 * `utime` and `stime` are fields 14 and 15, in clock ticks.
 */
export function stat(text: string, ticksPerSecond = 100): { userNs: CounterType; systemNs: CounterType } {
	const close = text.lastIndexOf(')');
	if (close < 0) return { userNs: 'unavailable', systemNs: 'unavailable' };
	// After ")" the next field is field 3 (state), so field n is at index n - 3.
	const fields = text.slice(close + 2).trim().split(/\s+/u);
	const ticks = BigInt(ticksPerSecond);
	const toNs = (value: string | undefined): CounterType =>
		value !== undefined && /^\d+$/u.test(value) ? BigInt(value) * nanosecondsPerSecond / ticks : 'unavailable';
	return { userNs: toNs(fields[14 - 3]), systemNs: toNs(fields[15 - 3]) };
}

/** Read resident memory (`VmRSS`) and its peak (`VmHWM`) from `/proc/<pid>/status`, in bytes. */
export function status(text: string): { rssBytes: CounterType; peakBytes: CounterType } {
	return { rssBytes: kibibytes(text, 'VmRSS'), peakBytes: kibibytes(text, 'VmHWM') };
}

/** Read storage bytes (`read_bytes`, `write_bytes`) from `/proc/<pid>/io`. */
export function io(text: string): { readBytes: CounterType; writeBytes: CounterType } {
	return { readBytes: field(text, 'read_bytes'), writeBytes: field(text, 'write_bytes') };
}

/** Sum received and sent bytes over every interface in `/proc/<pid>/net/dev`, without loopback. */
export function net(text: string): { rxBytes: CounterType; txBytes: CounterType } {
	let rx = 0n;
	let tx = 0n;
	let found = false;
	for (const line of text.split('\n').slice(2)) {
		const colon = line.indexOf(':');
		if (colon < 0) continue;
		const name = line.slice(0, colon).trim();
		if (name === 'lo') continue;
		const values = line.slice(colon + 1).trim().split(/\s+/u);
		if (values.length < 9 || !/^\d+$/u.test(values[0]!) || !/^\d+$/u.test(values[8]!)) continue;
		rx += BigInt(values[0]!);
		tx += BigInt(values[8]!);
		found = true;
	}
	return found ? { rxBytes: rx, txBytes: tx } : { rxBytes: 'unavailable', txBytes: 'unavailable' };
}

function kibibytes(text: string, name: string): CounterType {
	const match = new RegExp(`^${name}:\\s+(\\d+)\\s+kB$`, 'mu').exec(text);
	return match === null ? 'unavailable' : BigInt(match[1]!) * 1024n;
}

function field(text: string, name: string): CounterType {
	const match = new RegExp(`^${name}:\\s+(\\d+)$`, 'mu').exec(text);
	return match === null ? 'unavailable' : BigInt(match[1]!);
}
