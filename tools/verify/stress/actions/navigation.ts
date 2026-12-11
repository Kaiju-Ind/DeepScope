import type { Context } from './types.ts';
import type { Tab } from '../../types.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { INJECTED_MARKER } from '../pages.ts';

/** Apply document changes with the original seeded choices and shared tab model. */
export function create(context: Context & { activate: (label?: string) => Promise<void> }) {
	const { activate } = context;
	const { control, plan, random, model, pages, report, hooks, call } = context;
	const { rnd, int, chance, pick } = random;
	const { tabs, windows, closedTabIds, touchedAt, addWindow, windowLabelById, addTab, dropTab, touch, normalTabs, normalWindows, tabLabels } = model;
	const { fixtureUrl, randomUrl, isOurs } = pages;
	const { info, log, step } = report;
	/** Empty candidate sets do not identify a modeled tab. */
	const tabFor = (label: string | undefined) => label === undefined ? undefined : tabs.get(label);


	/** Prefer recently opened or activated tabs when requested, otherwise choose from all modeled tabs. */
	function navTarget(preferActive: boolean) {
		if (preferActive) {
			const recent = log.filter((e) => e.action === 'activate' || e.action === 'open').slice(-3).map((e) => e.tabId);
			const label = tabLabels((t) => recent.includes(t.id));
			if (label.length) return pick(label);
		}
		return pick(tabLabels());
	}


	/** Navigate a modeled tab, reset document-specific expected extras and record the new intended URL before the browser call. */
	async function navigate(label = navTarget(chance(0.5)), action = 'navigate') {
		const tab = tabFor(label);
		if (!tab) return;
		const url = tab.private ? `${fixtureUrl()}&pv=1` : randomUrl();
		touch(tab.id);
		tab.url = url;
		tab.extras = [];
		step(action, { tabId: tab.id, url });
		await call(action, `async (id, url) => { await browser.tabs.update(id, { url }); }`, tab.id, url);
	}


	/** Activate a tab and navigate after a short seeded delay to exercise cancellation while a scan may still be running. */
	async function navigateMidScan() {
		const label = pick(tabLabels());
		const tab = tabFor(label);
		if (!tab) return;
		await activate(label);
		await delay(50 + int(600));
		await navigate(label, 'navigate-mid-scan');
	}


	/** Use page-side location replacement to change the document without adding a navigation-history entry. */
	async function scriptReplace() {
		const label = navTarget(true);
		const tab = tabFor(label);
		if (!tab) return;
		const url = tab.private ? `${fixtureUrl()}&pv=1` : fixtureUrl();
		touch(tab.id);
		tab.url = url;
		tab.extras = [];
		step('location-replace', { tabId: tab.id, url });
		await call('location-replace', `async (id, url) => { await browser.scripting.executeScript({ target: { tabId: id }, func: (u) => location.replace(u), args: [url] }); }`, tab.id, url);
	}


	/** Exercise back and forward navigation, then let actual tab reads resolve which history entry remains visible. */
	async function historyHop() {
		const tab = tabFor(navTarget(true));
		if (!tab) return;
		const moves = Array.from({ length: 2 + int(5) }, () => chance(0.6) ? 'back' : 'forward');
		const gaps = moves.map(() => int(250));
		touch(tab.id);
		// Back and forward may stay inside one document (pushState entries), so a
		// rewrite's marker stays allowed.
		step('back-forward', { tabId: tab.id, moves });
		await call('back-forward', `async (id, moves, gaps) => {
			for (let i = 0; i < moves.length; i++) {
				await (moves[i] === 'back' ? browser.tabs.goBack(id) : browser.tabs.goForward(id)).catch(() => undefined);
				await new Promise((r) => setTimeout(r, gaps[i]));
			}
		}`, tab.id, moves, gaps);
		// The harness no longer knows which entry is showing; the checks read the tab's URL.
		tab.url = undefined;
	}


	/** Issue repeated reloads without waiting for each scan, using seeded gaps to expose document-lifecycle races. */
	async function reloadStorm() {
		const tab = tabFor(navTarget(true));
		if (!tab) return;
		const n = 3 + int(5);
		const gaps = Array.from({ length: n }, () => int(200));
		touch(tab.id);
		step('reload-storm', { tabId: tab.id, n, gaps });
		await call('reload-storm', `async (id, gaps) => {
			for (const gap of gaps) {
				browser.tabs.reload(id).catch(() => undefined);
				await new Promise((r) => setTimeout(r, gap));
			}
		}`, tab.id, gaps);
	}


	/** Change the fixture URL in the MAIN world without replacing the document or clearing its sticky observations. */
	async function pushState() {
		const tab = tabFor(navTarget(true));
		if (!tab) return;
		const path = pages.historyPath();
		touch(tab.id);
		step('push-state', { tabId: tab.id, path });
		await call('push-state', `async (id, path) => { await browser.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', func: (p) => history.pushState({}, '', location.pathname + p), args: [path] }); }`, tab.id, path);
	}


	/** Replace the page markup within the same document and add the injected marker to that document's permitted findings. */
	async function replaceContents() {
		const tab = tabFor(navTarget(true));
		if (!tab) return;
		touch(tab.id);
		tab.extras = [...new Set([...tab.extras, INJECTED_MARKER.name])];
		step('replace-contents', { tabId: tab.id });
		await call('replace-contents', `async (id, generator) => {
			await browser.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', args: [generator], func: (g) => {
				document.documentElement.innerHTML = '<head><title>Replaced</title><meta name="generator" content="' + g + '"></head><body><main>' + '<p>replaced</p>'.repeat(300) + '</main></body>';
			} });
		}`, tab.id, INJECTED_MARKER.generator);
	}
	return { navTarget, navigate, navigateMidScan, scriptReplace, historyHop, reloadStorm, pushState, replaceContents };
}
