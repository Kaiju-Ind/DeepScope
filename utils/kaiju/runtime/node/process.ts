/** Node.js subprocess adapter for {@link import('@kaiju-ind/worker/process')}. */
import { spawn } from 'node:child_process';
import process from 'node:process';
import { Readable, Writable } from 'node:stream';
import type { Adapter, SignalType, Spawned, SpawnOptionsType, StdioType } from '@kaiju-ind/worker/process/types';
import { Tracker } from '../process/descendants.ts';
import * as table from '../process/table.ts';

/** Node adapter settings. */
export interface OptionsType {
	/** Interval between process-table scans in `posix-descendants` mode. Defaults to 250 ms. */
	readonly refreshMs?: number;
}

/**
 * Creates the Node.js subprocess adapter.
 *
 * The adapter only translates Node child-process primitives to Web streams and
 * normalized status. Lifecycle ownership remains in `@kaiju-ind/worker/process`.
 */
export function create(settings: OptionsType = {}): Adapter {
	const trees = process.platform === 'win32'
		? Object.freeze(['direct-child'] as const)
		: table.supported()
		? Object.freeze(['direct-child', 'posix-process-group', 'posix-descendants'] as const)
		: Object.freeze(['direct-child', 'posix-process-group'] as const);
	return Object.freeze({
		trees,
		signal: 'SIGTERM',
		forceSignal: 'SIGKILL',
		/**
		 * Start one native child and expose its streams plus eventual exit result.
		 * Launch success is separate from command success. The Process owner above
		 * this adapter must consume or close streams, signal cancellation and join exit.
		 */
		async spawn(options: SpawnOptionsType): Promise<Spawned> {
			const child = spawn(options.command, [...options.arguments], {
				detached: options.tree === 'posix-process-group',
				...(options.cwd === undefined ? {} : { cwd: options.cwd }),
				env: options.clearEnv ? { ...(options.env ?? {}) } : { ...process.env, ...(options.env ?? {}) },
				stdio: [stdio(options.stdin), stdio(options.stdout), stdio(options.stderr)],
			});

			let rejectStatus!: (reason: unknown) => void;
			const status = new Promise<Readonly<{ code: number; success: boolean; signal?: string }>>((resolve, reject) => {
				rejectStatus = reject;
				child.once('exit', (code, signal) => {
					const normalized = code ?? 128;
					resolve(Object.freeze({
						code: normalized,
						success: code === 0 && signal === null,
						...(signal === null ? {} : { signal }),
					}));
				});
			});

			// Spawn admission and eventual exit are different receipts. Do not return streams for a failed launch.
			await new Promise<void>((resolve, reject) => {
				const spawned = () => {
					child.removeListener('error', failed);
					child.once('error', rejectStatus);
					resolve();
				};
				const failed = (error: Error) => {
					child.removeListener('spawn', spawned);
					reject(error);
				};
				child.once('spawn', spawned);
				child.once('error', failed);
			});
			if (child.pid === undefined) throw new Error('Node child process spawned without a process ID.');
			// Capture the validated process identity once. Group ownership and late liveness
			// probes must not depend on a mutable child-process property after spawn.
			const pid = child.pid;
			const tracker = options.tree === 'posix-descendants'
				? new Tracker(pid, {
					...(settings.refreshMs === undefined ? {} : { refreshMs: settings.refreshMs }),
					root(signal) {
						child.kill(signal as NodeJS.Signals);
					},
					signal(target, signal) {
						try {
							process.kill(target, signal as NodeJS.Signals | number);
						} catch (error) {
							if (!gone(error)) throw error;
						}
					},
				})
				: undefined;
			if (tracker !== undefined) void status.finally(() => tracker.exited()).catch(() => {});

			return Object.freeze({
				pid,
				...(child.stdin === null ? {} : { stdin: Writable.toWeb(child.stdin) as WritableStream<Uint8Array> }),
				...(child.stdout === null
					? {}
					: { stdout: Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array> }),
				...(child.stderr === null
					? {}
					: { stderr: Readable.toWeb(child.stderr) as unknown as ReadableStream<Uint8Array> }),
				status,
				kill(signal: SignalType) {
					if (tracker !== undefined) {
						if (!tracker.kill(signal as string)) {
							throw Object.assign(new Error('Owned process tree no longer exists.'), { code: 'ESRCH' });
						}
						return;
					}
					if (options.tree === 'posix-process-group') {
						// A detached POSIX child is the leader of a new process group. Signalling the
						// negative PID addresses that group, so descendants cannot outlive the owned tree.
						process.kill(-pid, signal as NodeJS.Signals | number);
						return;
					}
					child.kill(signal as NodeJS.Signals | number);
				},
				isGone: gone,
				...(tracker === undefined ? {} : { treeAlive: () => tracker.alive() }),
				...(options.tree === 'posix-process-group'
					? {
						treeAlive() {
							try {
								process.kill(-pid, 0);
								return true;
							} catch (error) {
								if (typeof error === 'object' && error !== null && 'code' in error) {
									if (error.code === 'ESRCH') return false;
									if (error.code === 'EPERM') return true;
								}
								throw error;
							}
						},
					}
					: {}),
			});
		},
	});
}

/** Whether a signalling error proves that the target no longer exists. */
function gone(error: unknown): boolean {
	return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ESRCH';
}

/** Maps generic stdio ownership to Node's spawn vocabulary. */
function stdio(value: StdioType): 'inherit' | 'ignore' | 'pipe' {
	if (value === 'inherit') return 'inherit';
	if (value === 'discard') return 'ignore';
	return 'pipe';
}
