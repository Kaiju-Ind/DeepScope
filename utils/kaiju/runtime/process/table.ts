/**
 * Read the operating-system process table: who is whose parent, and when each process started.
 *
 * A process ID alone cannot name a process over time, because the kernel reuses IDs. Every row therefore carries a
 * `start` identity. Two rows name the same process only when both `pid` and `start` match.
 *
 * ```text
 *  Linux   /proc/<pid>/stat ──► pid, parent, state, start (clock ticks since boot)
 *          falls back to ps when /proc cannot be read
 *  macOS   ps -A -o pid= -o ppid= -o stat= -o lstart= ──► pid, parent, state, start (start time text)
 *  other   not supported: read() returns undefined
 * ```
 *
 * Node reads `/proc` directly. Deno treats `/proc/<pid>` files as privileged and allows them only with
 * `--allow-all`, so under narrower permissions this module uses `ps` instead, which needs `--allow-run=ps`.
 * The first successful source is kept for the life of the process, so start identities stay comparable.
 *
 * @module
 */
import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import process from 'node:process';

/** One process: its ID, its parent's ID and an identity that changes when the ID is reused. */
export interface Row {
	/** Process ID. */
	readonly pid: number;
	/** Parent process ID. A process whose parent exited is re-parented, often to 1. */
	readonly parent: number;
	/** Start identity. It differs between two processes that held the same ID at different times. */
	readonly start: string;
	/** The process has exited and waits for its parent to collect it. It does no work and holds no resources. */
	readonly zombie: boolean;
}

/** Largest `ps` output this module will parse. A larger table is not one it can trust. */
const LIMIT = 8 * 1024 * 1024;

/** Linux source chosen on first use: `/proc`, or `ps` when `/proc` cannot be read. */
let source: 'proc' | 'ps' | undefined;

/** Whether an error only means the process exited between two reads. */
function vanished(error: unknown): boolean {
	const code = (error as { code?: unknown })?.code;
	return code === 'ENOENT' || code === 'ESRCH';
}

/** Pick the Linux source once: `/proc` when this process may read its own entry there, `ps` otherwise. */
function linuxSource(): 'proc' | 'ps' {
	if (source !== undefined) return source;
	try {
		readFileSync(`/proc/${process.pid}/stat`, 'utf8');
		source = 'proc';
	} catch {
		source = 'ps';
	}
	return source;
}

/** Platforms with a process table reader. */
export function supported(): boolean {
	return process.platform === 'linux' || process.platform === 'darwin';
}

/** Read the whole table, or `undefined` when the platform has no reader or the read failed. */
export function read(): readonly Row[] | undefined {
	try {
		if (process.platform === 'linux') return linuxSource() === 'proc' ? linux() : ps(['-A']);
		if (process.platform === 'darwin') return ps(['-A']);
	} catch {
		return undefined;
	}
	return undefined;
}

/** Read one process, or `undefined` when it does not exist. Linux reads one file; macOS reads the table. */
export function row(pid: number): Row | undefined {
	if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
	if (process.platform === 'linux' && linuxSource() === 'proc') {
		try {
			return stat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
		} catch {
			return undefined;
		}
	}
	if (!supported()) return undefined;
	try {
		return ps(['-p', String(pid)])?.find((item) => item.pid === pid);
	} catch {
		return undefined;
	}
}

/**
 * Return every descendant of `root`, deepest first, so a child stops before its parent.
 *
 * The walk follows parent IDs only from `root`. A descendant whose parent already exited has been re-parented and
 * is not reached; a caller that must keep it tracks it while its parent still lives.
 */
export function descendants(rows: readonly Row[], root: number): readonly Row[] {
	const children = new Map<number, Row[]>();
	for (const item of rows) {
		const group = children.get(item.parent);
		if (group === undefined) children.set(item.parent, [item]);
		else group.push(item);
	}
	const seen = new Set<number>([root]);
	const ordered: Row[] = [];
	const visit = (pid: number): void => {
		for (const child of children.get(pid) ?? []) {
			if (seen.has(child.pid)) continue;
			seen.add(child.pid);
			visit(child.pid);
			ordered.push(child);
		}
	};
	visit(root);
	return Object.freeze(ordered);
}

/**
 * Parse one `/proc/<pid>/stat` line. The command name sits in parentheses and may contain spaces or `)`, so fields
 * are read after the last `)`. Field 4 is the parent ID and field 22 the start time in clock ticks since boot.
 */
export function stat(text: string): Row | undefined {
	const open = text.indexOf('(');
	const close = text.lastIndexOf(')');
	if (open < 1 || close < open) return undefined;
	const pid = Number(text.slice(0, open).trim());
	const fields = text.slice(close + 2).trim().split(/\s+/u);
	const parent = Number(fields[1]);
	const start = fields[19];
	if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(parent) || parent < 0 || !start) return undefined;
	return Object.freeze({ pid, parent, start, zombie: fields[0] === 'Z' });
}

/**
 * Parse `ps -A -o pid= -o ppid= -o stat= -o lstart=` output. `stat` starts with `Z` for a zombie. `lstart` is a
 * fixed five-word time such as `Mon Nov 30 07:46:11 2026`; lines that do not match are skipped.
 */
export function parse(text: string): readonly Row[] {
	const rows: Row[] = [];
	for (const line of text.split(/\r?\n/u)) {
		const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+\d\d:\d\d:\d\d\s+\d+)\s*$/u.exec(line);
		if (!match) continue;
		const pid = Number(match[1]);
		const parent = Number(match[2]);
		if (!Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(parent)) continue;
		rows.push(
			Object.freeze({ pid, parent, start: match[4]!.replace(/\s+/gu, ' '), zombie: match[3]!.startsWith('Z') }),
		);
	}
	return Object.freeze(rows);
}

function linux(): readonly Row[] {
	const rows: Row[] = [];
	for (const name of readdirSync('/proc')) {
		if (!/^\d+$/u.test(name)) continue;
		try {
			const item = stat(readFileSync(`/proc/${name}/stat`, 'utf8'));
			if (item !== undefined) rows.push(item);
		} catch (error) {
			// The process exited between the directory read and the file read. Any other error means the table
			// cannot be trusted, so it is not silently returned with rows missing.
			if (!vanished(error)) throw error;
		}
	}
	return Object.freeze(rows);
}

/** Run `ps` with the same columns on Linux and macOS. `select` is `-A` for all processes or `-p <pid>`. */
function ps(select: readonly string[]): readonly Row[] | undefined {
	const result = spawnSync('ps', [...select, '-o', 'pid=', '-o', 'ppid=', '-o', 'stat=', '-o', 'lstart='], {
		stdio: ['ignore', 'pipe', 'ignore'],
		env: { LC_ALL: 'C', LANG: 'C' },
		timeout: 2000,
		killSignal: 'SIGKILL',
		maxBuffer: LIMIT,
	});
	// `ps -p` exits 1 when the process does not exist; that is an empty answer, not a failure.
	if (result.error !== undefined || result.stdout === null || (result.status !== 0 && result.status !== 1)) {
		return undefined;
	}
	return parse(new TextDecoder().decode(result.stdout));
}
