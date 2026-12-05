import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import { temporal } from '@kaiju-ind/duration/temporal';
import { partition } from '@kaiju-ind/workflow';
import { explain, type JobFactsType, type LimitType } from './explain.ts';

const now = temporal.Instant.from('2026-12-01T00:00:00Z');
const leaf = partition.leaf(3, ['org:a', 'p:x']);
const job: JobFactsType = {
	state: 'ready',
	available: now,
	leaf,
	constraints: [],
	finalizer: false,
	runPaused: false,
	now,
	ahead: 0,
};
const open: LimitType = { paused: false, max_active: null, rate_milli: null, burst: null, tat: null };
const org = partition.encode(['band:3', 'org:a']);

describe('explain', () => {
	it('says a ready, due job with no saved limits is eligible, and how many jobs are before it', () => {
		expect(explain({ ...job, ahead: 4 }, new Map(), new Map(), new Map())).toEqual({
			eligible: true,
			reasons: [],
			ahead: 4,
		});
	});

	it('lists every reason, not only the first, so clearing one limit shows the next', () => {
		const result = explain(
			{ ...job, constraints: ['host:x'], available: now.add({ seconds: 30 }), runPaused: true },
			new Map([[org, { ...open, paused: true, max_active: 2 }]]),
			new Map([['host:x', { ...open, max_active: 1 }]]),
			new Map([[org, 2], ['host:x', 1]]),
		);
		expect(result.eligible).toBe(false);
		expect(result.reasons).toEqual([
			{ kind: 'not_due', at: now.add({ seconds: 30 }) },
			{ kind: 'run_paused' },
			{ kind: 'node', path: ['band:3', 'org:a'], cause: 'paused' },
			{ kind: 'node', path: ['band:3', 'org:a'], cause: 'concurrency', active: 2, limit: 2 },
			{ kind: 'key', key: 'host:x', cause: 'concurrency', active: 1, limit: 1 },
		]);
	});

	it('reports when a rate allows the next start', () => {
		// 1 start per 2 seconds, and the last start set the next allowed instant 1.5 seconds from now.
		const limited = { ...open, rate_milli: 500, burst: 1, tat: now.add({ milliseconds: 1500 }) };
		const result = explain(job, new Map([[org, limited]]), new Map(), new Map());
		expect(result.reasons).toEqual([
			{ kind: 'node', path: ['band:3', 'org:a'], cause: 'rate', retryAt: now.add({ milliseconds: 1500 }) },
		]);
		expect(explain(job, new Map([[org, { ...limited, tat: now }]]), new Map(), new Map()).eligible).toBe(true);
	});

	it('lets a finalizer run while its run is paused, and reports a job that is not ready by its state', () => {
		expect(explain({ ...job, runPaused: true, finalizer: true }, new Map(), new Map(), new Map()).eligible).toBe(true);
		expect(explain({ ...job, state: 'claimed' }, new Map(), new Map(), new Map()).reasons).toEqual([
			{ kind: 'state', state: 'claimed' },
		]);
	});
});
