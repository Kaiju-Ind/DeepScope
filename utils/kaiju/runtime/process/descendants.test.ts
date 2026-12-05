/** The tracker keeps descendants it has seen, even after their parent exits, and never signals a reused ID. @module */
import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import type { Row } from './table.ts';
import { Tracker } from './descendants.ts';

/** A fake process table that a test edits between calls. */
function fake(rows: Row[]) {
	const sent: string[] = [];
	const state = { rows };
	const tracker = new Tracker(100, {
		refreshMs: 60_000,
		read: () => state.rows,
		row: (pid) => state.rows.find((item) => item.pid === pid),
		signal: (pid, signal) => sent.push(`${pid}:${signal}`),
		root: (signal) => sent.push(`root:${signal}`),
	});
	return { state, sent, tracker };
}

const row = (pid: number, parent: number, start = `s${pid}`, zombie = false): Row => ({ pid, parent, start, zombie });

describe('descendant tracker', () => {
	it('signals descendants deepest first, then the root', () => {
		const { sent, tracker } = fake([row(100, 1), row(101, 100), row(102, 101), row(103, 100)]);
		expect(tracker.kill('SIGTERM')).toBe(true);
		expect(sent).toEqual(['102:SIGTERM', '101:SIGTERM', '103:SIGTERM', 'root:SIGTERM']);
		tracker.exited();
	});

	it('keeps an orphaned descendant after its parent and the root exit', () => {
		const { state, sent, tracker } = fake([row(100, 1), row(101, 100), row(102, 101)]);
		// 101 exits; the kernel re-parents 102 to 1, so a walk from the root no longer reaches it.
		state.rows = [row(100, 1), row(102, 1)];
		tracker.refresh();
		tracker.exited();
		expect(tracker.alive()).toBe(true);
		expect(tracker.kill('SIGKILL')).toBe(true);
		expect(sent).toEqual(['102:SIGKILL']);
		state.rows = [];
		expect(tracker.alive()).toBe(false);
		expect(tracker.kill('SIGKILL')).toBe(false);
	});

	it('never treats a reused process ID or a zombie as a live descendant', () => {
		const { state, sent, tracker } = fake([row(100, 1), row(101, 100), row(102, 100)]);
		tracker.exited();
		// 101 exited and its ID now names an unrelated process; 102 exited and waits to be reaped.
		state.rows = [row(101, 1, 'other'), row(102, 100, 's102', true)];
		expect(tracker.alive()).toBe(false);
		expect(tracker.kill('SIGTERM')).toBe(false);
		expect(sent).toEqual([]);
	});

	it('reports the root alive until it exits, and stops scanning after', () => {
		let reads = 0;
		const tracker = new Tracker(100, {
			refreshMs: 60_000,
			read: () => (reads++, [row(100, 1)]),
			row: () => undefined,
			signal: () => {},
			root: () => {},
		});
		expect(tracker.alive()).toBe(true);
		tracker.exited();
		const before = reads;
		tracker.refresh();
		expect(tracker.alive()).toBe(false);
		expect(reads).toBe(before);
	});

	it('rejects an invalid root and a refresh interval that would spin', () => {
		const options = { signal: () => {}, root: () => {}, read: () => [] };
		expect(() => new Tracker(1, options)).toThrow(TypeError);
		expect(() => new Tracker(100, { ...options, refreshMs: 1 })).toThrow(RangeError);
	});
});
