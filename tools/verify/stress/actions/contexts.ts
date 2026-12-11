import type { Context } from './types.ts';
import type { Tab } from '../../types.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { INJECTED_MARKER } from '../pages.ts';

/** Acquire, close and reconcile browser contexts without owning the driver lifetime. */
export function create(context: Context & { navigate: (label?: string, action?: string) => Promise<void> }) {
	const { navigate } = context;
	const { control, plan, random, model, pages, report, hooks, call } = context;
	const { rnd, int, chance, pick } = random;
	const { tabs, windows, closedTabIds, touchedAt, addWindow, windowLabelById, addTab, dropTab, touch, normalTabs, normalWindows, tabLabels } = model;
	const { fixtureUrl, randomUrl, isOurs } = pages;
	const { info, log, step } = report;
	/** Empty candidate sets do not identify a modeled tab. */
	const tabFor = (label: string | undefined) => label === undefined ? undefined : tabs.get(label);


	/** Open a seeded URL in an existing normal window or create a normal window when none remains. */
	async function openTab() {
		const w = pick(normalWindows());
		if (!w) return newWindow();
		const url = randomUrl();
		const active = chance(0.6);
		const tab = await call('open', `async (windowId, url, active) => { const t = await browser.tabs.create({ windowId, url, active }); return { id: t.id, windowId: t.windowId, incognito: t.incognito, pinned: t.pinned }; }`, w.id, url, active);
		if (!tab) return;
		addTab(tab, url);
		touch(tab.id);
		step('open', { tabId: tab.id, url, active });
	}


	/** Exercise browser-window focus changes independently from the extension's modeled tab activation. */
	async function focusWindow() {
		const w = pick([...windows.values()]);
		if (!w) return;
		step('focus-window', { windowId: w.id });
		await call('focus-window', `async (id) => { await browser.windows.update(id, { focused: true }); }`, w.id);
	}


	/** Move or reorder a normal tab and update its modeled window only after the browser reports the move. */
	async function moveTab() {
		const label = pick(tabLabels((t) => !t.private));
		const targets = normalWindows();
		if (!label || targets.length < 1) return;
		const tab = tabFor(label);
		const target = pick(targets);
		if (!tab || !target) return;
		const index = chance(0.5) ? -1 : int(6);
		step(target.label === tab.windowLabel ? 'reorder' : 'move-window', { tabId: tab.id, toWindow: target.id, index });
		const moved = await call('move', `async (id, windowId, index) => { const r = await browser.tabs.move(id, { windowId, index }); const t = Array.isArray(r) ? r[0] : r; return t && { windowId: t.windowId }; }`, tab.id, target.id, index);
		if (moved) {
			const from = tab.windowLabel;
			tab.windowLabel = windowLabelById(moved.windowId) ?? target.label;
			if (from !== tab.windowLabel && ![...tabs.values()].some((t) => t.windowLabel === from)) windows.delete(from);
		}
	}


	/** Prefer closing recently active tabs while preserving enough tabs and one normal browsing context for the remaining scenario. */
	async function closeTab(label?: string) {
		// Prefer a tab that is probably mid-scan: one touched in the last few seconds.
		const recent = tabLabels((t) => (touchedAt.get(t.id)?.at(-1) ?? 0) > Date.now() - 3000);
		label ??= recent.length && chance(0.6) ? pick(recent) : pick(tabLabels());
		const tab = tabFor(label);
		if (!tab || tabs.size <= 3) return;
		// Never close the last tab of the last normal window.
		if (normalTabs().length <= 1 && !tab.private) return;
		touch(tab.id);
		step('close-tab', { tabId: tab.id, url: tab.url });
		await call('close-tab', `async (id) => { await browser.tabs.remove(id); }`, tab.id);
		dropTab(tab.label);
	}


	/** Close a selected window while preserving the last normal window and recording closure for each modeled member tab. */
	async function closeWindow() {
		const candidates = [...windows.values()].filter((w) => w.private || normalWindows().length > 1);
		const w = pick(candidates);
		if (!w) return;
		const members = [...tabs.values()].filter((t) => t.windowLabel === w.label);
		for (const t of members) touch(t.id);
		step('close-window', { windowId: w.id, tabIds: members.map((t) => t.id), private: w.private });
		await call('close-window', `async (id) => { await browser.windows.remove(id); }`, w.id);
		for (const t of members) dropTab(t.label);
		windows.delete(w.label);
	}


	/** Create a seeded set of tabs in a requested normal or private window and retain the browser's actual privacy result. */
	async function newWindow(isPrivate = false) {
		const urls = Array.from({ length: 1 + int(3) }, () => isPrivate ? `${fixtureUrl()}&pv=1` : randomUrl());
		const focused = chance(0.5);
		const created: { id: number; incognito?: boolean; tabs: Tab[] } | undefined = await call(isPrivate ? 'private-window' : 'new-window', `async (url, focused, incognito) => {
			const w = await browser.windows.create({ url, focused, ...(incognito ? { incognito: true } : {}) });
			const tabs = w.tabs ?? await browser.tabs.query({ windowId: w.id });
			return { id: w.id, incognito: w.incognito, tabs: tabs.map((t) => ({ id: t.id, windowId: t.windowId, incognito: t.incognito, pinned: t.pinned })) };
		}`, urls, focused, isPrivate);
		if (!created) return;
		if (isPrivate && !created.incognito) info.privateResults.push({ note: 'windows.create({ incognito: true }) returned a normal window' });
		addWindow(created.id, Boolean(created.incognito));
		created.tabs.forEach((t, i) => { addTab(t, urls[i]); touch(t.id); });
		step(isPrivate ? 'private-window' : 'new-window', { windowId: created.id, tabIds: created.tabs.map((t) => t.id), urls });
	}


	/** Exercise private-window creation, navigation and closure using only local fixtures and the browser's reported privacy state. */
	async function privateAction() {
		const privateWindow = [...windows.values()].find((w) => w.private);
		if (!privateWindow) return newWindow(true);
		const privateTabs = tabLabels((t) => t.private);
		if (chance(0.3)) {
			const w = privateWindow;
			const members = [...tabs.values()].filter((t) => t.windowLabel === w.label);
			for (const t of members) touch(t.id);
			step('close-window', { windowId: w.id, tabIds: members.map((t) => t.id), private: true });
			await call('close-window', `async (id) => { await browser.windows.remove(id); }`, w.id);
			for (const t of members) dropTab(t.label);
			windows.delete(w.label);
			return;
		}
		if (privateTabs.length && chance(0.6)) return navigate(pick(privateTabs), 'navigate-private');
		const url = `${fixtureUrl()}&pv=1`;
		const tab = await call('open-private', `async (windowId, url) => { const t = await browser.tabs.create({ windowId, url, active: true }); return { id: t.id, windowId: t.windowId, incognito: t.incognito, pinned: t.pinned }; }`, privateWindow.id, url);
		if (!tab) return;
		addTab(tab, url);
		touch(tab.id);
		step('open-private', { tabId: tab.id, url });
	}


	/** Reconcile the model with the browser after operations that create tabs the harness did not name. */
	async function syncModel(reason: string) {
		// Every tab still open, whatever it shows: a tab between documents can
		// briefly report about:blank and must not be mistaken for a closed one.
		const live: Tab[] | undefined = await call('sync', `async (controlWindowId) => (await browser.tabs.query({})).filter((t) => t.windowId !== controlWindowId).map((t) => ({ id: t.id, windowId: t.windowId, incognito: t.incognito, pinned: t.pinned, url: t.url || t.pendingUrl || '' }))`, control.windowId);
		if (!live) return;
		const liveIds = new Set(live.map((t) => t.id));
		for (const t of [...tabs.values()]) if (!liveIds.has(t.id)) dropTab(t.label);
		const known = new Set([...tabs.values()].map((t) => t.id));
		for (const t of live.sort((a, b) => a.id - b.id)) {
			if (known.has(t.id) || !isOurs(t.url)) continue;
			const label = addTab(t, t.url);
			touch(t.id);
			step('adopt-tab', { tabId: t.id, url: t.url, reason });
			void label;
		}
		for (const t of live.filter((x) => known.has(x.id) || isOurs(x.url))) {
			const model = [...tabs.values()].find((m) => m.id === t.id);
			if (model) {
				const w = windowLabelById(t.windowId) ?? addWindow(t.windowId, Boolean(t.incognito));
				model.windowLabel = w;
			}
		}
		for (const w of [...windows.values()]) if (![...tabs.values()].some((t) => t.windowLabel === w.label)) windows.delete(w.label);
	}
	return { openTab, focusWindow, moveTab, closeTab, closeWindow, newWindow, privateAction, syncModel };
}
