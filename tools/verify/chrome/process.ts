import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { signalProcessGroup } from '../process-group.ts';

/** Keep the final browser diagnostics without retaining an unbounded output stream. */
const STDERR_TAIL_CHARS = 16_384;

/** A failed launch retains the browser's final process state after cleanup. */
export class StartupError extends Error {
	/** Bounded native state retained after partial startup cleanup. */
	readonly diagnostics: Diagnostics;
	/** Preserve the original failure and the evidence captured after disposal. */
	constructor(cause: unknown, diagnostics: Diagnostics) {
		super(`Chrome startup failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
		this.name = 'ChromeStartupError';
		this.diagnostics = diagnostics;
	}
}

type Diagnostics = Partial<ReturnType<ReturnType<typeof own>['diagnostics']>> & { profileDirectory?: string };
export type Launch = { artifactDirectory: string; chrome: string; startupTimeoutMs?: number; requestTimeoutMs?: number; shutdownTimeoutMs?: number };

/**
 * Own one isolated Chromium process, its profile and its DevTools HTTP requests.
 *
 * Startup failure disposes every resource acquired so far. A successful caller
 * must await `close()`; it stops the browser before deleting its profile. The
 * deadlines also cover response bodies, and a process exit aborts current reads.
 * POSIX launches own a process group so termination reaches browser children.
 */
export async function launch({
	artifactDirectory,
	chrome,
	startupTimeoutMs = 15_000,
	requestTimeoutMs = 15_000,
	shutdownTimeoutMs = 2_000,
}: Launch) {
	/** Resources are acquired in order and released through the single close promise. */
	let profileDirectory: string | undefined;
	let processOwner: ReturnType<typeof own> | undefined;
	let closing: Promise<void> | undefined;

	/** Include the profile path on partial startup failures so cleanup is inspectable. */
	function diagnostics() {
		return { profileDirectory, ...processOwner?.diagnostics() };
	}

	/** Repeated callers share shutdown; a profile is removed only after process closure. */
	function close() {
		closing ??= (async () => {
			await processOwner?.stop(shutdownTimeoutMs);
			if (profileDirectory) await rm(profileDirectory, { recursive: true, force: true });
		})();
		return closing;
	}

	try {
		profileDirectory = await mkdtemp(join(tmpdir(), 'kaiju-deepscope-chrome-'));
		const args = [
			'--remote-debugging-port=0',
			`--user-data-dir=${profileDirectory}`,
			`--disable-extensions-except=${artifactDirectory}`,
			`--load-extension=${artifactDirectory}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--disable-background-networking',
			'--disable-component-update',
			'--disable-sync',
			...(process.platform === 'darwin' ? ['--password-store=basic', '--use-mock-keychain'] : []),
			'--disable-gpu',
			'--headless=new',
			'about:blank',
		];
		// Preserve the existing root-only launch policy; ordinary runners keep their sandbox.
		if (typeof process.getuid === 'function' && process.getuid() === 0) args.unshift('--no-sandbox');
		processOwner = own(spawn(chrome, args, {
			stdio: ['ignore', 'ignore', 'pipe'],
			detached: process.platform !== 'win32',
		}));
		const { port, version } = await waitForDevTools(profileDirectory, processOwner.signal, startupTimeoutMs);
		const endpoint = `http://127.0.0.1:${port}`;
		return {
			port,
			version,
			diagnostics,
			close,
			/** Open a target or read a DevTools endpoint within this browser's lifetime. */
			request<T = Record<string, unknown>>(path: string, init?: RequestInit) {
				return fetchJson<T>(`${endpoint}${path}`, init, processOwner!.signal, requestTimeoutMs);
			},
		};
	} catch (cause) {
		try {
			await close();
		} catch (cleanupError) {
			throw new StartupError(new AggregateError([cause, cleanupError],
				`${cause instanceof Error ? cause.message : String(cause)}; browser cleanup failed: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`), diagnostics());
		}
		throw new StartupError(cause, diagnostics());
	}
}

/** Observe spawn errors immediately and retain one close promise for every cleanup wait. */
function own(child: ChildProcess) {
	const lifetime = new AbortController();
	/** Process-local state survives stream closure so failed starts retain their cause. */
	let stderr = '';
	let processError: Error | undefined;
	let finished = false;
	let resolveClosed!: () => void;
	const closed = new Promise<void>((resolve) => { resolveClosed = resolve; });

	/** Drain stderr continuously, retaining only the bounded tail used by failure reports. */
	function capture(chunk: string) {
		stderr = `${stderr}${chunk}`.slice(-STDERR_TAIL_CHARS);
	}
	/** A failed spawn must reject startup instead of becoming an unhandled error event. */
	function failed(error: Error) {
		processError = error;
		lifetime.abort(error);
	}
	/** Close follows process exit and stdio closure, so its diagnostics include final output. */
	function finishedProcess(code: number | null, signal: NodeJS.Signals | null) {
		finished = true;
		child.off('error', failed);
		child.stderr?.off('data', capture);
		lifetime.abort(new Error(`Chrome closed (exit code ${code}, signal ${signal}).`));
		resolveClosed();
	}
	child.stderr?.setEncoding('utf8');
	child.stderr?.on('data', capture);
	child.on('error', failed);
	child.once('close', finishedProcess);

	/** Signal only this owned process group; an already removed group needs no further work. */
	async function terminate(signal: NodeJS.Signals, deadline: number) {
		if (!child.pid) return false;
		if (process.platform !== 'win32') return signalProcessGroup(child.pid, signal, deadline);
		try {
			if (!finished) child.kill(signal);
		} catch (error) {
			if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
		}
		return false;
	}

	return {
		signal: lifetime.signal,
		/** Snapshot only bounded process evidence, without exposing the mutable child handle. */
		diagnostics() {
			return { pid: child.pid, exitCode: child.exitCode, signal: child.signalCode, stderr, processError: processError?.message };
		},
		/** Await SIGKILL fallback as well as graceful exit before releasing the profile. */
		async stop(timeoutMs: number) {
			let deadline = performance.now() + timeoutMs;
			let groupGone = await terminate('SIGTERM', deadline);
			if (!await within(closed, groupGone ? Math.max(0, deadline - performance.now()) : timeoutMs)) {
				if (groupGone) throw new Error('Chrome process group exited but its native close did not finish; its profile was retained.');
				deadline = performance.now() + timeoutMs;
				groupGone = await terminate('SIGKILL', deadline);
				if (!await within(closed, groupGone ? Math.max(0, deadline - performance.now()) : timeoutMs)) {
					throw new Error('Chrome did not close after SIGKILL; its profile was retained.');
				}
			}
			// A browser may exit before a child. Remove any remaining members of its group.
			if (process.platform !== 'win32' && !groupGone) await terminate('SIGKILL', deadline);
		},
	};
}

/** Bound a shared close promise without adding an exit listener on every wait. */
async function within(closed: Promise<void>, timeoutMs: number) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			closed.then(() => true),
			new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); }),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Discover the browser-selected port from its profile and verify its advertised target within one deadline. */
async function waitForDevTools(profileDirectory: string, signal: AbortSignal, timeoutMs: number) {
	const record = join(profileDirectory, 'DevToolsActivePort');
	const expires = performance.now() + timeoutMs;
	let lastError;
	while (performance.now() < expires) {
		signal.throwIfAborted();
		let connection;
		try {
			const discoverySignal = AbortSignal.any([signal, AbortSignal.timeout(Math.max(1, Math.ceil(expires - performance.now())))]);
			const published = await readFile(record, { encoding: 'utf8', signal: discoverySignal });
			const [portText, target] = published.trim().split(/\r?\n/, 2);
			const port = Number(portText);
			if (!Number.isInteger(port) || port < 1 || port > 65_535 || !target?.startsWith('/devtools/browser/')) {
				throw new Error('Chrome DevToolsActivePort record is incomplete or invalid.');
			}
			const remaining = Math.ceil(expires - performance.now());
			if (remaining <= 0) break;
			const host = `127.0.0.1:${port}`;
			const version = await fetchJson<{ webSocketDebuggerUrl?: string }>(`http://${host}/json/version`, undefined, signal, remaining);
			const reportedUrl = version?.webSocketDebuggerUrl;
			const reportedTarget = typeof reportedUrl === 'string' ? URL.parse(reportedUrl) : null;
			if (reportedTarget?.protocol !== 'ws:' ||
				!reportedTarget.pathname.startsWith('/devtools/browser/') ||
				reportedTarget.pathname === '/devtools/browser/') {
				throw new Error('Chrome DevTools version response is missing a browser target.');
			}
			connection = { port, version, reportedUrl, expectedUrl: `ws://${host}${target}` };
		} catch (error) {
			lastError = error;
			signal.throwIfAborted();
			const remaining = expires - performance.now();
			if (remaining > 0) {
				try {
					await delay(Math.min(100, remaining), undefined, { signal });
				} catch (error) {
					// Preserve the process failure instead of the timer's generic AbortError.
					signal.throwIfAborted();
					throw error;
				}
			}
			continue;
		}

		signal.throwIfAborted();
		if (connection.reportedUrl !== connection.expectedUrl) {
			throw new Error('Chrome DevTools browser target does not match its profile.');
		}
		return { port: connection.port, version: connection.version };
	}
	throw new Error(`Chrome did not expose DevTools within ${timeoutMs}ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

/** Native fetch cancellation covers both the response headers and its JSON body. */
async function fetchJson<T>(url: string, init: RequestInit | undefined, lifetime: AbortSignal, timeoutMs: number): Promise<T> {
	const signal = AbortSignal.any([
		lifetime,
		AbortSignal.timeout(Math.max(1, timeoutMs)),
		...(init?.signal ? [init.signal] : []),
	]);
	const response = await fetch(url, { ...init, signal });
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`${response.status} ${response.statusText} for ${url}`);
	}
	return await response.json();
}
