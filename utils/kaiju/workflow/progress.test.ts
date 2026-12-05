import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as instrument from '@kaiju-ind/telemetry/instrument';
import * as progress from '@kaiju-ind/telemetry/progress';
import { memory } from '@kaiju-ind/telemetry';
import { value, writer } from './progress.ts';
import type { SavedType } from './progress.ts';

describe('progress writer', () => {
	it('saves the newest snapshot and coalesces writes that arrive during a save', async () => {
		const saved: SavedType[] = [];
		let release!: () => void;
		const first = new Promise<void>((resolve) => release = resolve);
		const tee = writer(instrument.noop, async (entry) => {
			saved.push(entry);
			if (saved.length === 1) await first;
		});
		const owner = { instrument: tee.instrument };
		progress.report(owner, { key: 'job-1', done: 1, total: 100 });
		await Promise.resolve();
		await Promise.resolve();
		for (let done = 2; done <= 100; done++) progress.report(owner, { key: 'job-1', done, total: 100 });
		release();
		await tee.drain();
		expect(saved.length).toBeLessThanOrEqual(3);
		expect(saved.at(-1)?.completed).toEqual(100);
		expect(saved.at(-1)?.total).toEqual(100);
	});

	it('keeps forwarding every notice to the application instrument', async () => {
		const records = memory();
		const base = instrument.create({ reporter: records });
		const tee = writer(base, async () => {});
		const owner = { instrument: tee.instrument };
		const stages = progress.stages(owner, { key: 'job-2' });
		stages.enter('fetch').end();
		tee.instrument.notice('other.event', { a: 1 });
		await tee.instrument.flush();
		const names = records.records.map((event) => event.name);
		expect(names.includes('progress.stage.start')).toBe(true);
		expect(names.includes('progress.stage.end')).toBe(true);
		expect(names.includes('other.event')).toBe(true);
	});

	it('a failed save never throws and the next snapshot is still written', async () => {
		let calls = 0;
		const tee = writer(instrument.noop, async () => {
			calls++;
			if (calls === 1) throw new Error('database away');
		});
		const owner = { instrument: tee.instrument };
		progress.report(owner, { key: 'job-3', done: 1 });
		await tee.drain();
		progress.report(owner, { key: 'job-3', done: 2 });
		await tee.drain();
		expect(calls).toEqual(2);
	});

	it('maps a snapshot to the standard progress value', () => {
		const mapped = value({
			key: 'k',
			done: 3,
			total: 10,
			stage: 'parse',
			stages: { fetch: { entries: 1, exclusiveMs: 5 } },
			at: '2026-01-01T00:00:00.000Z',
		});
		expect(mapped.completed).toEqual(3);
		expect(mapped.total).toEqual(10);
		expect(mapped.message).toEqual('parse');
		expect((mapped.data as { key: string }).key).toEqual('k');
		// done above total is not a valid progress count, so it is left out rather than rejected.
		const over = value({ key: 'k', done: 11, total: 10, stages: {}, at: '2026-01-01T00:00:00.000Z' });
		expect(over.completed).toEqual(undefined);
	});
});
