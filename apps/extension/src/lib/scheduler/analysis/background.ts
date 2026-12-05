import type { Generation } from '../../../utils/generation.ts';

/**
 * In-memory work that shares the analysis lane without a durable record.
 * A replacement browser background can collect fresh observation evidence on
 * the next page mutation without recovering these page-derived session keys.
 */
export interface BackgroundTaskInput {
	/** A second submission with this key joins the task while it is queued. */
	readonly key: string;
	/** A tab whose retirement cancels this queued task. */
	readonly tabId: number;
	/** Run after analysis dispatch grants this task a turn. */
	readonly run: () => Promise<void>;
}

export interface QueuedTask {
	readonly input: BackgroundTaskInput;
	readonly tabGeneration: number;
	readonly completion: PromiseWithResolvers<void>;
}

interface Options {
	readonly generations: Generation<number>;
	readonly onEnqueue: () => void;
	readonly log: ((event: string, details?: Record<string, unknown>) => void) | undefined;
}

/** Own pending background refreshes while the analysis scheduler owns lane ordering. */
export function create({ generations, onEnqueue, log }: Options) {
	const pending = new Map<string, QueuedTask>();

	return {
		enqueue(input: BackgroundTaskInput): Promise<void> {
			const existing = pending.get(input.key);
			if (existing) return existing.completion.promise;

			const completion = Promise.withResolvers<void>();
			pending.set(input.key, { input, tabGeneration: generations.capture(input.tabId), completion });
			onEnqueue();
			return completion.promise;
		},

		/** Taking a task releases its key so a later mutation can queue another refresh. */
		take(): QueuedTask | undefined {
			for (const [key, task] of pending) {
				pending.delete(key);
				return task;
			}
			return undefined;
		},

		/** A task error is returned to its caller while the analysis lane can keep running. */
		async run({ input, tabGeneration, completion }: QueuedTask): Promise<void> {
			if (!generations.isCurrent(input.tabId, tabGeneration)) {
				completion.resolve();
				return;
			}
			try {
				await input.run();
				completion.resolve();
			} catch (error) {
				log?.('scheduler-background-task-failed', {
					key: input.key,
					tabId: input.tabId,
					errorType: error instanceof Error ? error.name : typeof error,
				});
				completion.reject(error);
			}
		},

		/** Settle waiting callers once the scheduler has retired the tab generation. */
		cancelTab(tabId: number): void {
			for (const [key, task] of pending) {
				if (task.input.tabId !== tabId) continue;
				pending.delete(key);
				task.completion.resolve();
			}
		},
	};
}
