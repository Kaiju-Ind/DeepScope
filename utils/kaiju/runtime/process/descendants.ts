/**
 * Track every descendant of one child process by parent ID, for the `posix-descendants` tree mode.
 *
 * Why it exists: a process group does not hold a tree whose members start their own groups. Playwright, for
 * example, starts each browser as the leader of a new process group, so signalling the worker's group misses the
 * browser and its renderers. Their parent IDs still point back to the worker, so walking parent IDs reaches them.
 *
 * ```text
 *  worker (our child) ──► browser (own group) ──► renderer, renderer, gpu
 *        ▲                      ▲                        ▲
 *        └─ signalled last      └──── found by parent ID, signalled deepest first
 * ```
 *
 * The rule that makes the walk work: a descendant is only found while its parent is alive. Once a parent exits, the
 * kernel re-parents its children and the walk from the root no longer reaches them. So the tracker records each
 * descendant it sees, with its start identity, and keeps tracking it after its parent exits:
 *
 * - while the root lives, a timer scans the table every `refreshMs` and records new descendants;
 * - `kill()` scans once more, then signals every recorded descendant deepest first, then the root;
 * - `alive()` is true while the root lives or any recorded descendant still exists with the same start identity.
 *
 * Limits, stated plainly:
 *
 * - A descendant that starts and loses its parent within one refresh interval is never seen.
 * - On macOS the start identity has one-second precision, so an ID reused within the same second is not told apart.
 * - Signalling a process that is not our direct child needs the authority to do so: under Deno, unrestricted
 *   `--allow-run`, or the `/bin/kill` host of the Deno adapter.
 *
 * @module
 */
import * as table from './table.ts';

/** How the tracker reads and signals processes. Adapters supply runtime-specific signalling. */
export interface Options {
	/** Send one signal to a process that is not the root. Errors for an exited process must be ignored here. */
	readonly signal: (pid: number, signal: string | 0) => void;
	/** Send one signal to the root through the runtime's own child handle. */
	readonly root: (signal: string | 0) => void;
	/** Interval between scans while the root lives. Defaults to 250 ms. */
	readonly refreshMs?: number;
	/** Table reader. Tests inject a fake one; the default reads the operating system. */
	readonly read?: () => readonly table.Row[] | undefined;
	/** Single-process reader. Tests inject a fake one; the default reads the operating system. */
	readonly row?: (pid: number) => table.Row | undefined;
}

/** Live set of descendants of one root process. */
export class Tracker {
	readonly #pid: number;
	readonly #options: Options;
	readonly #read: () => readonly table.Row[] | undefined;
	readonly #row: (pid: number) => table.Row | undefined;
	/** Recorded descendants in the order they should be signalled: deepest first. */
	#known = new Map<number, string>();
	#order: number[] = [];
	#exited = false;
	#timer: ReturnType<typeof setInterval> | undefined;

	constructor(pid: number, options: Options) {
		if (!Number.isSafeInteger(pid) || pid < 2) throw new TypeError('Invalid root process identity.');
		this.#pid = pid;
		this.#options = options;
		this.#read = options.read ?? table.read;
		this.#row = options.row ?? table.row;
		const refreshMs = options.refreshMs ?? 250;
		if (!Number.isFinite(refreshMs) || refreshMs < 10) throw new RangeError('refreshMs must be at least 10.');
		this.refresh();
		this.#timer = setInterval(() => this.refresh(), refreshMs);
		// A timer that only watches must never keep the host alive: Node exposes unref() on the handle, Deno a function.
		const deno = (globalThis as { Deno?: { unrefTimer?: (id: number) => void } }).Deno;
		if (typeof this.#timer === 'number') deno?.unrefTimer?.(this.#timer);
		else (this.#timer as { unref?: () => void }).unref?.();
	}

	/** Recorded descendant IDs, deepest first. For diagnostics and tests. */
	get known(): readonly number[] {
		return Object.freeze([...this.#order]);
	}

	/** Scan the table and record new descendants. Does nothing after the root exited. */
	refresh(): void {
		if (this.#exited) return;
		const rows = this.#read();
		if (rows === undefined) return;
		const found = table.descendants(rows, this.#pid);
		const order: number[] = [];
		for (const item of found) {
			if (!this.#known.has(item.pid) || this.#known.get(item.pid) !== item.start) this.#known.set(item.pid, item.start);
			order.push(item.pid);
		}
		// Keep descendants seen earlier that the walk no longer reaches (their parent exited) at the front: they are
		// already orphans and are signalled before the processes that still have parents.
		const rest = this.#order.filter((pid) => !order.includes(pid) && this.#known.has(pid));
		this.#order = [...rest, ...order];
	}

	/** Mark the root as exited and stop scanning. Recorded descendants stay tracked. */
	exited(): void {
		this.#exited = true;
		if (this.#timer !== undefined) clearInterval(this.#timer);
		this.#timer = undefined;
	}

	/**
	 * Signal every live recorded descendant deepest first, then the root. Returns `false` when nothing was alive to
	 * receive the signal, so the caller can report the tree as gone.
	 */
	kill(signal: string): boolean {
		this.refresh();
		let sent = false;
		for (const pid of this.#order) {
			if (!this.#live(pid)) continue;
			this.#options.signal(pid, signal);
			sent = true;
		}
		if (!this.#exited) {
			this.#options.root(signal);
			sent = true;
		}
		return sent;
	}

	/** True while the root lives or any recorded descendant still exists with its recorded start identity. */
	alive(): boolean {
		if (!this.#exited) {
			this.refresh();
			return true;
		}
		let any = false;
		for (const pid of [...this.#order]) {
			if (this.#live(pid)) any = true;
			else {
				this.#known.delete(pid);
				this.#order = this.#order.filter((item) => item !== pid);
			}
		}
		return any;
	}

	/** A recorded process is live when its ID exists with the same start identity and it has not exited (zombie). */
	#live(pid: number): boolean {
		const start = this.#known.get(pid);
		if (start === undefined) return false;
		const current = this.#row(pid);
		return current !== undefined && current.start === start && !current.zombie;
	}
}
