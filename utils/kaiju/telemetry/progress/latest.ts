/**
 * A reporter that keeps only the newest progress snapshot per key.
 *
 * It reads the notices of `progress.ts` and folds them into one small snapshot per key: units done, the current
 * stage, and per-stage entries and exclusive time. Each change is handed to `write`, for example to update one row
 * in a database. Every other event passes through untouched to an optional `next` reporter, so the same stream can
 * also feed a full trace.
 *
 * The snapshot stays within `bytesPerKey` of JSON: the details go first, then the stages with the least time.
 *
 * @module
 */
import type { Event, Reporter } from '../types.ts';

/** The newest progress of one key. */
export interface SnapshotType {
	/** Key of the work. */
	readonly key: string;
	/** Units finished so far. */
	readonly done?: number;
	/** Units in total, when known. */
	readonly total?: number;
	/** Stage that is running now, if any. */
	readonly stage?: string;
	/** Entries and exclusive milliseconds per stage name. */
	readonly stages: Readonly<Record<string, { readonly entries: number; readonly exclusiveMs: number }>>;
	/** Latest details from `report()`. */
	readonly detail?: Readonly<Record<string, string | number | boolean>>;
	/** Time of the newest event folded in. */
	readonly at: string;
	/** True when the byte budget removed details or stages. */
	readonly trimmed?: boolean;
}

/** Options of `latest()`. */
export interface LatestOptions {
	/** Receive each changed snapshot. Errors are swallowed: progress must never fail the work. */
	write(snapshot: SnapshotType): void | Promise<void>;
	/** Largest snapshot, in bytes of JSON. Default 4096. */
	readonly bytesPerKey?: number;
	/** Reporter that receives every event too, such as a trace exporter. */
	readonly next?: Reporter;
}

type Mutable = {
	key: string;
	done?: number;
	total?: number;
	stage?: string;
	stages: Record<string, { entries: number; exclusiveMs: number }>;
	detail?: Record<string, string | number | boolean>;
	at: string;
	trimmed?: boolean;
};

/** Create a reporter that keeps the newest progress snapshot per key. */
export function latest(options: LatestOptions): Reporter & { snapshot(key: string): SnapshotType | undefined } {
	const budget = options.bytesPerKey ?? 4096;
	const kept = new Map<string, Mutable>();
	return {
		report(event: Event) {
			const forward = options.next?.report(event);
			if (!event.name.startsWith('progress.')) return forward;
			const key = event.fields.key;
			if (typeof key !== 'string') return forward;
			const snapshot = kept.get(key) ?? { key, stages: {}, at: event.at };
			snapshot.at = event.at;
			const fields = event.fields;
			if (event.name === 'progress.report') {
				if (typeof fields.done === 'number') snapshot.done = fields.done;
				if (typeof fields.total === 'number') snapshot.total = fields.total;
				if (typeof fields.stage === 'string') snapshot.stage = fields.stage;
				const detail: Record<string, string | number | boolean> = {};
				for (const [name, value] of Object.entries(fields)) {
					if (name.startsWith('detail.') && ['string', 'number', 'boolean'].includes(typeof value)) {
						detail[name.slice(7)] = value as string | number | boolean;
					}
				}
				if (Object.keys(detail).length > 0) snapshot.detail = detail;
			} else if (event.name === 'progress.stage.start' && typeof fields.stage === 'string') {
				snapshot.stage = fields.stage;
			} else if (event.name === 'progress.stage.end' && typeof fields.stage === 'string') {
				const total = snapshot.stages[fields.stage] ?? { entries: 0, exclusiveMs: 0 };
				total.entries += 1;
				total.exclusiveMs += typeof fields.exclusiveMs === 'number' ? fields.exclusiveMs : 0;
				snapshot.stages[fields.stage] = total;
				if (snapshot.stage === fields.stage) delete snapshot.stage;
			}
			trim(snapshot, budget);
			kept.set(key, snapshot);
			Promise.resolve().then(() => options.write(structuredClone(snapshot))).catch(() => {});
			return forward;
		},
		async flush() {
			await options.next?.flush?.();
		},
		snapshot(key: string) {
			const found = kept.get(key);
			return found === undefined ? undefined : structuredClone(found);
		},
	};
}

/** Fit a snapshot into the byte budget: drop details first, then the stages with the least exclusive time. */
function trim(snapshot: Mutable, budget: number): void {
	const size = () => new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
	if (size() <= budget) return;
	snapshot.trimmed = true;
	delete snapshot.detail;
	const order = Object.entries(snapshot.stages).sort((a, b) => a[1].exclusiveMs - b[1].exclusiveMs);
	for (const [name] of order) {
		if (size() <= budget) return;
		delete snapshot.stages[name];
	}
}
