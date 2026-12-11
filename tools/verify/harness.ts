// Browser-neutral parts of the real-browser verification: reading DeepScope's
// state from an extension page, judging it, and the scenario matrix itself.
// Each driver (firefox.ts, safari.ts) installs the build, opens a control
// page, and passes the browser-specific operations in as hooks.
import type { Extension, Result, Detail, State } from './types.ts';
import { setTimeout as delay } from 'node:timers/promises';


const BAD_EVENT = /unavailable|failed|timeout|error|mismatch/i;
// Work for a document the tab already left is canceled by design; so is an
// identity lookup while the tab is between documents.
const EXPECTED = /canceled|navigated away|no longer owns|inspectable URL yet|^tab-unavailable$/i;
// Logged once each time the background page or worker starts.
const BACKGROUND_START_EVENT = 'matcher-executor-selected';


/**
 * In-page helper every control-page script can call: the stored entries whose
 * keys start with one of `prefixes`. Safari refuses storage.local.get(null)
 * once storage holds about 1 MiB ("exceeded maximum data size allowed per
 * call"), so it lists keys with getKeys() and reads them in batches, halving
 * a batch that is still too large. Values over the limit on their own are
 * reported under `__unreadable`.
 */
const READ_STORAGE = `async function readStorage(prefixes = ['']) {
	const area = browser.storage.local;
	const wanted = (key) => prefixes.some((prefix) => key.startsWith(prefix));
	if (typeof area.getKeys !== 'function') {
		return Object.fromEntries(Object.entries(await area.get(null)).filter(([key]) => wanted(key)));
	}
	const keys = (await area.getKeys()).filter(wanted);
	const out = {};
	const unreadable = [];
	const read = async (batch) => {
		try { Object.assign(out, await area.get(batch)); } catch (error) {
			if (batch.length === 1) { unreadable.push(batch[0]); return; }
			const mid = batch.length >> 1;
			await read(batch.slice(0, mid));
			await read(batch.slice(mid));
		}
	};
	for (let i = 0; i < keys.length; i += 40) await read(keys.slice(i, i + 40));
	if (unreadable.length) Object.defineProperty(out, '__unreadable', { value: unreadable, enumerable: false });
	return out;
}`;

/** Wrap an async function source so `execAsync` runs it and reports its result or error. */
export function asyncScript(body: string) {
	return `const done = arguments[arguments.length - 1];
		 ${READ_STORAGE}
		 const fn = ${body};
		 fn(...Array.from(arguments).slice(0, -1)).then((v) => done({ ok: true, v }), (e) => done({ ok: false, e: String(e && e.message || e) }));`;
}

/** Select warning, error and known failure events while excluding the harness's documented expected shutdown cases. */
export function problems(state: State) {
	return state.events.filter((e) => (e.level === 'error' || e.level === 'warning' || BAD_EVENT.test(e.event ?? '') || e.code === 'CONTENT_SCRIPT_UNAVAILABLE')
		&& !EXPECTED.test(e.message ?? '') && !EXPECTED.test(e.event ?? ''));
}

/** Poll a scenario until its completion condition or deadline; timeout returns the last observation with an explicit marker. */
export async function waitFor<T extends { done: boolean }>(check: () => Promise<T>, timeoutMs = 30_000, intervalMs = 500): Promise<T & { timedOut?: boolean }> {
	const start = Date.now();
	let last: T | undefined;
	while (Date.now() - start < timeoutMs) {
		last = await check();
		if (last.done) return last;
		await delay(intervalMs);
	}
	if (!last) throw new RangeError('Scenario polling needs enough time for one observation.');
	return { ...last, timedOut: true };
}

/** Create a bounded state summary, adding full event text only for timeout or explicitly verbose verification. */
export function summarize(state: State, timedOut = false) {
	const verbose = timedOut || process.env.VERIFY_VERBOSE;
	const injected = state.events.filter((e) => /^content-runtime/.test(e.event ?? '')).map((e) => e.event);
	const timings = state.events.map((e) => /\[timing\] (collector\.content-rpc\.collect-observation-batch|background\.content-runtime\.ensure) (\w+) in (\d+)ms/.exec(e.event ?? '')).filter((match): match is RegExpExecArray => match !== null).map((m) => `${m[1]!.split('.').at(-1)} ${m[2]} ${m[3]}ms`);
	return { url: state.url, tabStatus: state.status, active: state.active, ...(state.snapshotUrl !== state.url ? { snapshotUrl: state.snapshotUrl } : {}), badge: state.badge, names: state.names.slice(0, 12), count: state.names.length, contentRuntime: [...new Set(injected)], timings: timings.slice(0, 6), problems: problems(state).slice(0, 8), ...(verbose ? { events: state.events.map((e) => `${e.t % 100000} ${e.surface} ${e.event}${e.code ? ' ' + e.code : ''}${e.message ? ' ' + e.message : ''}${e.stats ? ' ' + e.stats : ''}`) } : {}) };
}

/**
 * Helpers bound to one control page. `ext(body, ...args)` runs an async
 * function source in an extension page and returns its value.
 */
export function createHarness(ext: Extension) {
	const results: Result[] = [];

	/** Tab, badge, stored results and journal events for one tab since `since`. */
	function tabState(tabId: number, since = 0): Promise<State> {
		return ext(`async (tabId, since) => {
			const all = await readStorage(['rd:session', 'diagnostics:record:']);
			const index = all['rd:session-index:' + tabId];
			const latest = index?.entries?.slice().sort((a, b) => b.updatedAt - a.updatedAt)[0];
			let names = [];
			let status;
			let source;
			let snapshotUrl;
			if (latest) {
				const key = 'rd:session:' + latest.key.tabId + ':' + latest.key.frameId + ':' + latest.key.documentId;
				const snapshot = all[key];
				names = (snapshot?.analysis?.results ?? []).map((r) => r.name);
				status = snapshot?.status;
				source = snapshot?.source;
				snapshotUrl = snapshot?.analysis?.url;
			}
			const events = Object.entries(all)
				.filter(([k, v]) => k.startsWith('diagnostics:record:') && v.timestamp >= since && (v.properties?.tabId === tabId || v.surface === 'content' || v.level === 'error' || v.level === 'warning'))
				.map(([, v]) => v)
				.sort((a, b) => a.timestamp - b.timestamp)
				.map((v) => ({ t: v.timestamp, tabId: v.properties?.tabId, surface: v.surface, level: v.level, event: v.properties?.event ?? v.message?.slice(0, 120), code: v.properties?.code, message: v.properties?.message ?? v.properties?.errorMessage, ...(v.properties?.event === 'dom-scan' ? { stats: ['elementCount', 'selectorCheckCount', 'routeCheckCount', 'matchCount', 'yieldCount', 'durationMs', 'scope'].map((k) => k + '=' + v.properties[k]).join(' ') } : {}) }));
			let tab;
			try { tab = await browser.tabs.get(tabId); } catch { tab = undefined; }
			const badge = tab ? await browser.action.getBadgeText({ tabId }) : undefined;
			return { url: tab?.url, active: tab?.active, status: tab?.status, badge, names, snapshotUrl, snapshotStatus: status, source, events };
		}`, tabId, since);
	}

	/** Number of background starts recorded in the journal since `since`. */
	function backgroundStarts(since = 0) {
		return ext(`async (since, event) => Object.entries(await readStorage(['diagnostics:record:']))
			.filter(([k, v]) => k.startsWith('diagnostics:record:') && v.timestamp >= since && v.surface === 'background' && v.properties?.event === event).length`, since, BACKGROUND_START_EVENT);
	}

	/** Wait until a tab shows results (badge and stored names), or report what it showed. */
	function waitForResults(tabId: number, since: number, { timeoutMs = 30_000, expect = [], url }: { timeoutMs?: number; expect?: string[]; url?: string } = {}) {
		return waitFor(async () => {
			const state = await tabState(tabId, since);
			const hasExpected = expect.every((name) => state.names.includes(name));
			// Right after tabs.update the tab still reports the previous URL.
			const current = state.snapshotUrl === state.url && (!url || Boolean(state.url?.startsWith(url)));
			return { done: current && state.names.length > 0 && hasExpected && Boolean(state.badge), state };
		}, timeoutMs);
	}

	/** Append one scenario result with its evidence and print a bounded diagnostic summary. */
	function record(scenario: string, pass: boolean | null, details: Detail) {
		results.push({ scenario, pass, ...details });
		console.log(`${pass === null ? 'SKIP' : pass ? 'PASS' : 'FAIL'} ${scenario} ${JSON.stringify(details).slice(0, 600)}`);
	}

	/** Error and warning journal records with their properties, for VERIFY_VERBOSE diagnosis. */
	function errorRecords(limit = 20) {
		return ext(`async (limit) => Object.values(await readStorage(['diagnostics:record:']))
			.filter((v) => v && typeof v === 'object' && 'surface' in v && (v.level === 'error' || v.level === 'warning'))
			.sort((a, b) => b.timestamp - a.timestamp)
			.slice(0, limit)
			.map((v) => ({ t: v.timestamp, surface: v.surface, level: v.level, message: v.message, properties: v.properties }))`, limit);
	}

	return { ext, results, tabState, backgroundStarts, waitForResults, record, errorRecords };
}