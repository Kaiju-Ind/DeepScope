import type { Extension, Hooks, Tab } from '../types.ts';
import type * as schedule from './schedule.ts';
import type * as models from './model.ts';
import type * as documents from './pages.ts';
import type * as reports from './report.ts';
import * as navigation from './actions/navigation.ts';
import * as contexts from './actions/contexts.ts';
import { setTimeout as delay } from 'node:timers/promises';

import { INJECTED_MARKER } from './pages.ts';

/**
 * Own browser mutations for one run. Successful creation and reconciliation
 * update the shared model; action errors remain evidence for the final report.
 * Every choice borrows the same random stream used by page selection.
 */
export function create(ext: Extension, control: { windowId: number }, plan: ReturnType<typeof schedule.plan>, random: ReturnType<typeof schedule.random>, model: ReturnType<typeof models.create>, pages: ReturnType<typeof documents.create>, report: ReturnType<typeof reports.create>, hooks: Hooks) {
	const { rnd, int, chance, pick } = random;
	const { tabs, windows, closedTabIds, touchedAt, addWindow, windowLabelById, addTab, dropTab, touch, normalTabs, normalWindows, tabLabels } = model;
	const { fixtureUrl, randomUrl, isOurs } = pages;
	const { info, log, step } = report;
	/** An empty candidate list has no modeled tab; it must not invent an identity. */
	const tabFor = (label: string | undefined) => label === undefined ? undefined : tabs.get(label);

	/** Execute a browser action and count normalized failures without stopping the remaining stress sequence. */
	async function call(action: string, body: string, ...args: unknown[]) {
		try {
			return await ext(body, ...args);
		} catch (error) {
			const message = String(error instanceof Error ? error.message : error).replace(/\d+/g, 'N').slice(0, 160);
			const key = `${action}: ${message}`;
			info.actionErrors[key] = (info.actionErrors[key] ?? 0) + 1;
			return undefined;
		}
	}

	/** Activate the selected modeled tab and retain the action without assuming analysis has already settled. */
	async function activate(label = pick(tabLabels())) {
		const tab = tabFor(label);
		if (!tab) return;
		step('activate', { tabId: tab.id });
		await call('activate', `async (id) => { await browser.tabs.update(id, { active: true }); }`, tab.id);
	}

	/** Exercise rapid tab activation with seeded short gaps so multiple scans may overlap. */
	async function burst() {
		const n = 4 + int(12);
		const ids = [];
		for (let i = 0; i < n; i++) {
			const label = pick(tabLabels());
			if (!label) return;
			ids.push(tabFor(label)!.id);
		}
		const gaps = ids.map(() => int(90));
		step('switch-burst', { tabIds: ids, gaps });
		await call('switch-burst', `async (ids, gaps) => {
			for (let i = 0; i < ids.length; i++) {
				browser.tabs.update(ids[i], { active: true }).catch(() => undefined);
				await new Promise((r) => setTimeout(r, gaps[i]));
			}
		}`, ids, gaps);
	}

	/** Duplicate a tab within the plan's capacity and treat the new document as a fresh observation owner. */
	async function duplicate() {
		const tab = tabFor(pick(tabLabels()));
		if (!tab || tabs.size >= plan.maxTabs) return;
		const dup = await call('duplicate', `async (id) => { const t = await browser.tabs.duplicate(id); return t && { id: t.id, windowId: t.windowId, incognito: t.incognito, pinned: t.pinned, url: t.url }; }`, tab.id);
		if (!dup) return;
		const label = addTab(dup, tab.url);
		tabFor(label)!.extras = [];
		touch(dup.id);
		step('duplicate', { tabId: tab.id, tabIds: [tab.id, dup.id] });
	}

	/** Toggle a modeled tab's pinned state and record the browser action for later lifecycle checks. */
	async function pin() {
		const tab = tabFor(pick(tabLabels()));
		if (!tab) return;
		tab.pinned = !tab.pinned;
		step(tab.pinned ? 'pin' : 'unpin', { tabId: tab.id });
		await call('pin', `async (id, pinned) => { await browser.tabs.update(id, { pinned }); }`, tab.id, tab.pinned);
	}

	/** Open and close a temporary full-page panel for a normal tab without adding that surface to the inspected-tab model. */
	async function openPanel() {
		const tab = tabFor(pick(tabLabels((t) => !t.private)));
		const w = pick(normalWindows());
		if (!tab || !w) return;
		const stay = 300 + int(3000);
		step('panel-page', { tabId: tab.id, stay });
		await call('panel-page', `async (tabId, windowId, stay) => {
			const panel = await browser.tabs.create({ windowId, url: browser.runtime.getURL('panel.html?tab=' + tabId), active: true });
			await new Promise((r) => setTimeout(r, stay));
			await browser.tabs.remove(panel.id);
		}`, tab.id, w.id, stay);
	}

	/** Exercise the host's sidebar toggle hook and retain unsupported or failed action details separately from invariants. */
	async function sidebar() {
		const index = int(4);
		step('toggle-sidebar', { index });
		try {
			await hooks.toggleSidebar!(index);
		} catch (error) {
			info.actionErrors[`toggle-sidebar: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`] = (info.actionErrors[`toggle-sidebar: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`] ?? 0) + 1;
		}
	}

	/** Use the host's restore-tab action and resynchronize model identities after the browser recreates contexts. */
	async function restoreClosed() {
		step('undo-close-tab');
		try {
			await hooks.undoCloseTab!();
		} catch (error) {
			info.actionErrors[`undo-close-tab: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`] = (info.actionErrors[`undo-close-tab: ${String(error instanceof Error ? error.message : error).slice(0, 120)}`] ?? 0) + 1;
		}
		await delay(300);
		await syncModel('restored');
	}

	const shared = { ext, control, plan, random, model, pages, report, hooks, call };
	const { navTarget, navigate, navigateMidScan, scriptReplace, historyHop, reloadStorm, pushState, replaceContents } = navigation.create({ ...shared, activate });
	const { openTab, focusWindow, moveTab, closeTab, closeWindow, newWindow, privateAction, syncModel } = contexts.create({ ...shared, navigate });

	const actions = [
		{ name: 'open', weight: 10, /** Allow another tab only while the stress plan's tab capacity has room. */ when: () => tabs.size < plan.maxTabs, run: openTab },
		{ name: 'activate', weight: 14, /** Require a modeled tab before selecting an activation target. */ when: () => tabs.size > 0, /** Choose the activation target at execution time so it reflects the current tab model. */ run: () => activate() },
		{ name: 'switch-burst', weight: 8, /** Require multiple tabs before exercising a rapid activation burst. */ when: () => tabs.size > 1, run: burst },
		{ name: 'focus-window', weight: 4, /** Offer a window-focus change only when more than one modeled window exists. */ when: () => windows.size > 1, run: focusWindow },
		{ name: 'move', weight: 6, /** Require multiple tabs before scheduling a move or reorder action. */ when: () => tabs.size > 1, run: moveTab },
		{ name: 'close-tab', weight: 6, /** Keep a reserve of modeled tabs before offering a close-tab action. */ when: () => tabs.size > 4, /** Select a close candidate at execution time using the recent-activity policy. */ run: () => closeTab() },
		{ name: 'close-window', weight: 1.5, /** Preserve the last normal window when offering a random window-close action. */ when: () => normalWindows().length > 1, run: closeWindow },
		{ name: 'new-window', weight: 2, /** Reserve both window capacity and room for the new window's possible three tabs. */ when: () => normalWindows().length < plan.maxWindows && tabs.size < plan.maxTabs - 2, /** Use the normal-window default for this action; private-window actions have their own owner. */ run: () => newWindow() },
		{ name: 'navigate', weight: 12, /** Require an existing modeled tab before offering navigation. */ when: () => tabs.size > 0, /** Select the navigation target and URL when the action executes, using the current model. */ run: () => navigate() },
		{ name: 'navigate-mid-scan', weight: 6, /** Require a tab before the activate-then-navigate race scenario. */ when: () => tabs.size > 0, run: navigateMidScan },
		{ name: 'location-replace', weight: 4, /** Require a tab before attempting page-side location replacement. */ when: () => tabs.size > 0, run: scriptReplace },
		{ name: 'back-forward', weight: 5, /** Require a tab before exercising its navigation history. */ when: () => tabs.size > 0, run: historyHop },
		{ name: 'reload-storm', weight: 3, /** Require a tab before issuing repeated reloads. */ when: () => tabs.size > 0, run: reloadStorm },
		{ name: 'push-state', weight: 4, /** Require a tab before injecting a same-document URL change. */ when: () => tabs.size > 0, run: pushState },
		{ name: 'replace-contents', weight: 4, /** Require a tab before replacing its current document markup. */ when: () => tabs.size > 0, run: replaceContents },
		{ name: 'panel-page', weight: 3, /** Require a modeled target before attempting the temporary panel-page scenario. */ when: () => tabs.size > 0, run: openPanel },
		{ name: 'toggle-sidebar', weight: 2, /** Offer sidebar toggles only when the browser harness supplies that capability. */ when: () => Boolean(hooks.toggleSidebar), run: sidebar },
		{ name: 'duplicate', weight: 2, /** Require a source tab and spare tab capacity before offering duplication. */ when: () => tabs.size > 0 && tabs.size < plan.maxTabs, run: duplicate },
		{ name: 'pin', weight: 2, /** Require an existing tab before toggling pinned state. */ when: () => tabs.size > 0, run: pin },
		{ name: 'undo-close-tab', weight: 2, /** Require a restore capability, a known closed tab and available tab capacity before undoing closure. */ when: () => Boolean(hooks.undoCloseTab) && closedTabIds.size > 0 && tabs.size < plan.maxTabs, run: restoreClosed },
		{ name: 'private', weight: 2, /** Offer private-window actions only when the browser harness declares the capability. */ when: () => Boolean(hooks.privateWindows), run: privateAction },
	];

	/** Draw from currently eligible actions using their configured weights and the run's seeded random source. */
	function chooseAction() {
		const available = actions.filter((a) => a.when());
		let r = rnd() * available.reduce((sum, a) => sum + a.weight, 0);
		for (const a of available) {
			r -= a.weight;
			if (r <= 0) return a;
		}
		return available.at(-1);
	}

	/** Execute a bounded action sequence with seeded user-like gaps; each action owns its browser operation and evidence. */
	async function act(n: number) {
		for (let i = 0; i < n; i++) {
			const action = chooseAction();
			if (!action) throw new Error('The stress plan has no eligible browser action.');
			await action.run();
			// Users are fast: most gaps are shorter than a scan.
			const gap = chance(0.7) ? int(150) : int(1500);
			if (gap) await delay(gap);
		}
	}

	return { call, openTab, newWindow, burst, act, syncModel };
}
