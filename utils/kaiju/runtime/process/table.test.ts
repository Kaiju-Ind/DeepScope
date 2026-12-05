/** The process table reader names processes by ID and start identity, and walks descendants deepest first. @module */
import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import process from 'node:process';
import * as table from './table.ts';

const row = (pid: number, parent: number, start = `s${pid}`, zombie = false): table.Row => ({
	pid,
	parent,
	start,
	zombie,
});

describe('process table', () => {
	it('parses a /proc stat line whose command contains spaces and parentheses', () => {
		const fields = Array.from({ length: 50 }, (_, index) => String(index));
		fields[0] = 'S';
		fields[1] = '7';
		fields[19] = '123456';
		expect(table.stat(`42 (a (b) c) ${fields.join(' ')}`)).toEqual({
			pid: 42,
			parent: 7,
			start: '123456',
			zombie: false,
		});
		fields[0] = 'Z';
		expect(table.stat(`42 (x) ${fields.join(' ')}`)?.zombie).toBe(true);
		expect(table.stat('garbage')).toBeUndefined();
	});

	it('parses ps output with state and a five-word start time, and skips other lines', () => {
		const rows = table.parse([
			'    1     0 Ss   Mon Nov 30 07:46:11 2026',
			'  812     1 Z+   Mon Nov 30 07:47:02 2026',
			'PID PPID STAT STARTED',
			'',
		].join('\n'));
		expect(rows).toEqual([
			{ pid: 1, parent: 0, start: 'Mon Nov 30 07:46:11 2026', zombie: false },
			{ pid: 812, parent: 1, start: 'Mon Nov 30 07:47:02 2026', zombie: true },
		]);
	});

	it('returns descendants deepest first and ignores other trees and cycles', () => {
		const rows = [row(10, 1), row(11, 10), row(12, 11), row(13, 10), row(20, 1), row(30, 31), row(31, 30)];
		expect(table.descendants(rows, 10).map((item) => item.pid)).toEqual([12, 11, 13]);
		expect(table.descendants(rows, 30).map((item) => item.pid)).toEqual([31]);
		expect(table.descendants(rows, 99)).toEqual([]);
	});

	it('reads this process from the live table where the platform has a reader', () => {
		if (!table.supported()) return;
		const self = table.row(process.pid);
		expect(self?.pid).toBe(process.pid);
		expect(table.read()?.some((item) => item.pid === process.pid && item.start === self?.start)).toBe(true);
		expect(table.row(-1)).toBeUndefined();
	});
});
