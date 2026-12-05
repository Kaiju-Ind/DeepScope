/**
 * Save an attempt's telemetry progress as its saved progress.
 *
 * Activity code reports progress with `@kaiju-ind/telemetry/progress` (`report()` and `stages()`) on the attempt's
 * context. This module watches those notices, keeps the newest snapshot with `latest()`, and saves it through the
 * store as the standard `ProgressEffect`. Clients read it with `observe()`, as before.
 *
 * ```text
 *  activity ── progress.report(ctx, …) ──► instrument (tee) ──► application instrument (trace, logs)
 *           ── progress.stages(ctx, …) ──►        │
 *                                                 └──► latest() ──► newest snapshot ──► store.report()
 *                                                                    (one write at a time, older ones skipped)
 * ```
 *
 * Writes are serial and coalesced: while one write runs, newer snapshots replace each other, and only the newest is
 * written next. So a loop that reports 10,000 times costs a few writes, not 10,000. Progress never fails the work:
 * a failed write is dropped, and the next snapshot tries again.
 *
 * The saved progress keeps one snapshot per attempt. Use one key per attempt (for example the job id); with more
 * keys, the newest snapshot of any key wins.
 *
 * @module
 */
import type { Attributes, Instrument } from '@kaiju-ind/telemetry/instrument';
import { latest } from '@kaiju-ind/telemetry/progress';
import type { SnapshotType } from '@kaiju-ind/telemetry/progress';
import type { Fields } from '@kaiju-ind/telemetry/types';
import type { JsonValue } from '@kaiju-ind/schema';

/** Progress value saved for one snapshot, in the shape of the standard progress effect. */
export interface SavedType {
	readonly completed?: number;
	readonly total?: number;
	readonly message?: string;
	readonly data: JsonValue;
}

/** An instrument that also saves progress, and a way to wait for the last save. */
export interface ProgressWriterType {
	/** Pass to the attempt's context. Every call also reaches the application's instrument. */
	readonly instrument: Instrument;
	/** Wait until the newest snapshot is saved or dropped. Call it before the attempt settles. */
	drain(): Promise<void>;
}

/**
 * Convert one snapshot to the standard progress value. Units map to `completed` and `total`, the running stage to
 * `message`, and the rest (key, stage times, details) to `data`.
 *
 * @param snapshot Newest snapshot from `latest()`.
 */
export function value(snapshot: SnapshotType): SavedType {
	const counted = snapshot.done !== undefined && (snapshot.total === undefined || snapshot.done <= snapshot.total);
	return {
		...(counted ? { completed: snapshot.done } : {}),
		...(counted && snapshot.total !== undefined ? { total: snapshot.total } : {}),
		...(snapshot.stage === undefined ? {} : { message: snapshot.stage }),
		data: {
			key: snapshot.key,
			at: snapshot.at,
			stages: snapshot.stages,
			...(snapshot.detail === undefined ? {} : { detail: snapshot.detail }),
			...(snapshot.trimmed ? { trimmed: true } : {}),
		},
	};
}

/**
 * Tee an instrument so progress notices are saved too.
 *
 * @param base The application's instrument. It still receives every span and notice.
 * @param save Save one progress value. Errors are dropped.
 * @param bytesPerKey Largest snapshot in bytes of JSON. Default 4096.
 *
 * @example
 * ```ts
 * import * as instrument from '@kaiju-ind/telemetry/instrument';
 * import * as progress from '@kaiju-ind/telemetry/progress';
 * import { writer } from './progress.ts';
 *
 * const saved: unknown[] = [];
 * const tee = writer(instrument.noop, async (value) => void saved.push(value));
 * progress.report({ instrument: tee.instrument }, { key: 'job-1', done: 3, total: 10 });
 * await tee.drain();
 * console.log(saved.length); // 1
 * ```
 */
export function writer(
	base: Instrument,
	save: (value: SavedType) => Promise<void>,
	bytesPerKey = 4096,
): ProgressWriterType {
	let next: SnapshotType | undefined;
	let running: Promise<void> | undefined;

	async function loop(): Promise<void> {
		while (next !== undefined) {
			const snapshot = next;
			next = undefined;
			try {
				await save(value(snapshot));
			} catch {
				// Progress is telemetry: a lost write is replaced by the next snapshot.
			}
		}
		running = undefined;
	}

	const reporter = latest({
		bytesPerKey,
		write(snapshot) {
			next = snapshot;
			running ??= loop();
		},
	});

	async function drain(): Promise<void> {
		// latest() hands each snapshot over in a microtask; let it arrive before waiting.
		await Promise.resolve();
		await Promise.resolve();
		while (running !== undefined) await running;
	}

	const instrument: Instrument = Object.freeze({
		span: base.span.bind(base),
		capture: base.capture.bind(base),
		notice(name: string, fields: Attributes = {}, level: 'debug' | 'info' | 'warning' = 'info') {
			base.notice(name, fields, level);
			if (!name.startsWith('progress.')) return;
			const clean: Record<string, Fields[string]> = {};
			for (const [key, field] of Object.entries(fields)) if (field !== undefined) clean[key] = field;
			void reporter.report({
				kind: 'telemetry-event',
				name,
				level,
				message: name,
				at: new Date().toISOString(),
				fields: clean,
			});
		},
		async flush() {
			await drain();
			await base.flush();
		},
	});
	return Object.freeze({ instrument, drain });
}
