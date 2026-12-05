import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import { memory } from '../mod.ts';
import * as instrument from '../instrument.ts';
import * as progress from './mod.ts';

function setup() {
	let now = 0;
	const snapshots: progress.SnapshotType[] = [];
	const trace = memory();
	const sink = progress.latest({ write: (snapshot) => void snapshots.push(snapshot), next: trace, bytesPerKey: 400 });
	const owner = { instrument: instrument.create({ reporter: sink }) };
	return { owner, sink, trace, snapshots, clock: () => now, move: (ms: number) => (now += ms) };
}

describe('stage timing', () => {
	it('counts a parent stage without the time of its child stages', async () => {
		const { owner, clock, move } = setup();
		const stages = progress.stages(owner, { key: 'job', clock });
		const outer = stages.enter('acquire');
		move(10);
		const inner = stages.enter('parse');
		move(30);
		expect(inner.end()).toEqual({ exclusiveMs: 30, inclusiveMs: 30 });
		move(5);
		expect(outer.end()).toEqual({ exclusiveMs: 15, inclusiveMs: 45 });
		expect(stages.totals()).toEqual({
			parse: { entries: 1, exclusiveMs: 30 },
			acquire: { entries: 1, exclusiveMs: 15 },
		});
	});

	it('keeps the order of repeated stages in the trace while the snapshot keeps totals', async () => {
		const { owner, sink, trace, clock, move } = setup();
		const stages = progress.stages(owner, { key: 'job', clock });
		for (const name of ['http', 'browser', 'http']) {
			const stage = stages.enter(name);
			move(name === 'http' ? 1 : 2);
			stage.end();
		}
		await owner.instrument.flush();
		const order = trace.records.filter((event) => event.name === progress.names.end).map((event) => event.fields.stage);
		expect(order).toEqual(['http', 'browser', 'http']);
		expect(sink.snapshot('job')!.stages).toEqual({
			http: { entries: 2, exclusiveMs: 2 },
			browser: { entries: 1, exclusiveMs: 2 },
		});
	});
});

describe('latest snapshots', () => {
	it('keeps the newest progress per key and passes every event on', async () => {
		const { owner, sink, trace } = setup();
		progress.report(owner, { key: 'a', done: 1, total: 4 });
		progress.report(owner, { key: 'a', done: 3, total: 4, detail: { url: 'https://example.com' } });
		progress.report(owner, { key: 'b', done: 1 });
		await owner.instrument.flush();
		expect(sink.snapshot('a')).toMatchObject({ done: 3, total: 4, detail: { url: 'https://example.com' } });
		expect(sink.snapshot('b')!.done).toBe(1);
		expect(trace.records).toHaveLength(3);
	});

	it('trims details first, then the smallest stages, to stay within the byte budget', async () => {
		const { owner, sink, clock, move } = setup();
		progress.report(owner, { key: 'job', done: 1, detail: { note: 'x'.repeat(300) } });
		const stages = progress.stages(owner, { key: 'job', clock });
		for (let index = 0; index < 20; index++) {
			const stage = stages.enter(`stage-${index}`);
			move(index + 1);
			stage.end();
		}
		await owner.instrument.flush();
		const snapshot = sink.snapshot('job')!;
		expect(snapshot.trimmed).toBe(true);
		expect(snapshot.detail).toBeUndefined();
		expect(new TextEncoder().encode(JSON.stringify(snapshot)).byteLength).toBeLessThanOrEqual(400);
		expect(snapshot.stages['stage-19']).toBeDefined();
	});
});
