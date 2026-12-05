/**
 * Progress and stage timing built on telemetry.
 *
 * A long job needs two views of its progress. A customer wants the latest state: 40 of 120 pages, now parsing. An
 * operator debugging a slow job wants the whole story in order: HTTP, then a browser, then HTTP again. A bounded
 * snapshot cannot keep that order. This module records one stream of telemetry notices and lets reporters build
 * both views from it.
 *
 * ```text
 *  job code ── stage('fetch') … end()  ─┐
 *           ── report({ done, total }) ─┼─► notices: progress.stage.start / .end, progress.report
 *                                       │
 *              trace reporter ◄─────────┤   every notice, in order: the chronological trace
 *              latest() reporter ◄──────┘   newest snapshot per key, within a byte budget
 * ```
 *
 * Stage time is **exclusive**: while a child stage runs, its parent's own clock stops, so the same time is never
 * counted twice. The inclusive time (parent plus children) is reported too.
 *
 * Progress is telemetry: a reporter may drop it under load. Billing data belongs in meters, which are never
 * dropped.
 *
 * @example
 * ```ts
 * import * as instrument from '@kaiju-ind/telemetry/instrument';
 * import * as progress from '@kaiju-ind/telemetry/progress';
 * import { memory } from '@kaiju-ind/telemetry';
 *
 * const records = memory();
 * const owner = { instrument: instrument.create({ reporter: records }) };
 * const stages = progress.stages(owner, { key: 'job-1' });
 * const fetch = stages.enter('fetch');
 * progress.report(owner, { key: 'job-1', done: 1, total: 3 });
 * fetch.end();
 * await owner.instrument.flush();
 * console.log(records.records.map((event) => event.name));
 * ```
 *
 * @module
 */
import { get } from '../instrument.ts';
import type { Attributes, Instrument } from '../instrument.ts';

/** Anything that may carry a borrowed instrument, such as an execution context. */
export type OwnerType = { readonly instrument?: Instrument };

/** One progress value. */
export interface ProgressValue {
	/** Key of the work: a run, an operation or an attempt id. Snapshots are kept per key. */
	readonly key: string;
	/** Units finished so far. */
	readonly done: number;
	/** Units in total, when known. */
	readonly total?: number;
	/** Current stage name, when the caller tracks one outside `stages()`. */
	readonly stage?: string;
	/** Small scalar details, such as `{ url: 'https://…' }`. */
	readonly detail?: Readonly<Record<string, string | number | boolean>>;
}

/** Notice names this module sends. Reporters can filter on them. */
export const names = Object.freeze({
	report: 'progress.report',
	start: 'progress.stage.start',
	end: 'progress.stage.end',
});

/** Report progress as one telemetry notice. Never throws when the reporter is full. */
export function report(owner: OwnerType, value: ProgressValue): void {
	const fields: Record<string, string | number | boolean | undefined> = {
		key: value.key,
		done: value.done,
		total: value.total,
		stage: value.stage,
	};
	for (const [name, detail] of Object.entries(value.detail ?? {})) fields[`detail.${name}`] = detail;
	get(owner).notice(names.report, fields as Attributes, 'info');
}

/** Options of `stages()`. */
export interface StagesOptions {
	/** Key of the work, copied to every notice. */
	readonly key: string;
	/** Monotonic clock in milliseconds. Default `performance.now()`. */
	readonly clock?: () => number;
}

/** A running stage. */
export interface StageType {
	/** Stage name. */
	readonly name: string;
	/** End the stage. Ending it twice does nothing. Returns its exclusive and inclusive time in milliseconds. */
	end(attributes?: Attributes): { readonly exclusiveMs: number; readonly inclusiveMs: number };
}

/** Per-stage totals kept by a `stages()` tracker. */
export interface StageTotals {
	/** Times the stage was entered. */
	readonly entries: number;
	/** Time spent in the stage itself, without child stages, in milliseconds. */
	readonly exclusiveMs: number;
}

/** A stage tracker for one piece of work. */
export interface StagesType {
	/** Enter a stage. A stage entered while another runs is its child. */
	enter(name: string, attributes?: Attributes): StageType;
	/** Totals per stage name so far. */
	totals(): Readonly<Record<string, StageTotals>>;
}

/**
 * Track nested stages of one piece of work and send `progress.stage.start` and `progress.stage.end` notices with
 * a sequence number, so a trace keeps their exact order.
 */
export function stages(owner: OwnerType, options: StagesOptions): StagesType {
	const clock = options.clock ?? (() => performance.now());
	const open: { name: string; started: number; paused: number; resumed: number; own: number; done: boolean }[] = [];
	const totals = new Map<string, { entries: number; exclusiveMs: number }>();
	let sequence = 0;
	return {
		enter(name, attributes = {}) {
			const now = clock();
			const parent = open.at(-1);
			if (parent !== undefined) parent.own += now - parent.resumed;
			const frame = { name, started: now, paused: 0, resumed: now, own: 0, done: false };
			open.push(frame);
			get(owner).notice(names.start, { ...attributes, key: options.key, stage: name, sequence: ++sequence }, 'debug');
			return {
				name,
				end(endAttributes = {}) {
					if (frame.done) return { exclusiveMs: frame.own, inclusiveMs: 0 };
					const at = clock();
					// Close any child left open, so an early return in a child cannot freeze the parent's clock.
					while (open.at(-1) !== frame && open.length > 0) {
						const child = open.pop()!;
						child.done = true;
						child.own += at - child.resumed;
					}
					open.pop();
					frame.done = true;
					frame.own += at - frame.resumed;
					const outer = open.at(-1);
					if (outer !== undefined) outer.resumed = at;
					const total = totals.get(name) ?? { entries: 0, exclusiveMs: 0 };
					total.entries += 1;
					total.exclusiveMs += frame.own;
					totals.set(name, total);
					const result = { exclusiveMs: frame.own, inclusiveMs: at - frame.started };
					get(owner).notice(names.end, {
						...endAttributes,
						key: options.key,
						stage: name,
						sequence: ++sequence,
						exclusiveMs: result.exclusiveMs,
						inclusiveMs: result.inclusiveMs,
					}, 'debug');
					return result;
				},
			};
		},
		totals() {
			return Object.fromEntries([...totals].map(([name, total]) => [name, { ...total }]));
		},
	};
}

export { latest } from './latest.ts';
export type { LatestOptions, SnapshotType } from './latest.ts';
