import type { Context } from './types.ts';
import type { Session } from './webdriver/session.ts';
import { setTimeout as delay } from 'node:timers/promises';
import { createHarness, problems, summarize, waitFor } from './harness.ts';
import * as stress from './stress/index.mjs';
import { verify as verifyPermissions } from './scenarios/permissions.ts';
export { asyncScript, createHarness } from './harness.ts';

export const SCENARIOS = ['preinstall', 'active-load', 'background-tab', 'spa', 'real-sites', 'busy-page', 'navigate-mid-scan', 'close-mid-scan', 'idle-wake', 'panel-page', 'reinstall', 'restricted', 'heavy', 'history', 'nav-loop', 'reload-storm', 'spa-self-navigate', 'stress', 'permission-revoked'];


/**
 * Run the scenario matrix after the extension is installed and the control
 * page is open.
 *
 * `context` holds the fixture `origin`, whether active-match proof was explicitly
 * requested (`closeMidScanRequired`), the pre-install tabs `wpTab` and
 * `preinstallTab` (the local SPA fixture), `want(name)`, `idleMs`, `stressRounds`, and hooks:
 * - `backgroundState()` → a short string, or undefined when the browser
 *   cannot report it (then the journal's background starts are used);
 * - `memory()` → optional extension process memory;
 * - `openExtensionTab(path)` → a WebDriver handle for a new extension tab;
 * - `ensureControl()` → reopen the control page if the browser closed it;
 * - `reinstall()` → reinstall the build in place, or undefined to skip;
 * - `restrictedUrls` → pages where the browser refuses extension scripts.
 */
export async function runScenarios(session: Pick<Session, 'switchTo' | 'exec' | 'close'> | undefined, harness: ReturnType<typeof createHarness>, context: Context) {
	const { ext, tabState, backgroundStarts, waitForResults, record } = harness;
	const { origin, wpTab, preinstallTab, want, hooks } = context;
	if (!wpTab) throw new Error('The browser did not expose the primary fixture tab.');
	const mainWindowId = wpTab.windowId;
	/** Activate an existing fixture tab through the extension control context without changing its URL. */
	const activate = (id: number) => ext(`async (id) => { await browser.tabs.update(id, { active: true }); }`, id);
	/** Navigate and activate the selected fixture tab through the extension control context. */
	const go = (id: number, url: string) => ext(`async (id, url) => { await browser.tabs.update(id, { url, active: true }); }`, id, url);

	if (want('preinstall')) {
		if (!preinstallTab) throw new Error('The browser did not expose the pre-install fixture tab.');
		// No event fires for an already-loaded active tab at install time.
		await delay(4000);
		const idle = await tabState(wpTab.id, context.installedAt);
		record('preinstall-active-tab-without-event', true, { note: 'informational: scanned without any trigger?', scanned: idle.names.length > 0, ...summarize(idle) });
		// Activating the pre-existing background tab must inject and scan it.
		const since = Date.now();
		await activate(preinstallTab.id);
		const activated = await waitForResults(preinstallTab.id, since, { expect: ['Docusaurus'] });
		record('preinstall-tab-activated', !activated.timedOut, summarize(activated.state, activated.timedOut));
		const since2 = Date.now();
		await activate(wpTab.id);
		const back = await waitForResults(wpTab.id, since2, { expect: ['WordPress'] });
		record('preinstall-switch-back', !back.timedOut, summarize(back.state, back.timedOut));
	}

	if (want('active-load')) {
		const since = Date.now();
		await go(wpTab.id, `${origin}/wp.html?load=1`);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/wp.html?load=1`, expect: ['WordPress', 'jQuery'] });
		record('active-tab-load', !loaded.timedOut, summarize(loaded.state, loaded.timedOut));
	}

	const checkInactiveTab = want('background-tab');
	const checkSpaNavigation = want('spa');
	if (checkInactiveTab || checkSpaNavigation) {
		const url = `${origin}/spa.html`;
		const since = Date.now();
		const tab = await ext(`async (windowId, url) => browser.tabs.create({ windowId, url, active: false })`, mainWindowId, url);
		if (checkInactiveTab) {
			await delay(4000);
			const hidden = await tabState(tab.id, since);
			const scanned = Boolean(hidden.snapshotUrl || hidden.names.length || hidden.badge);
			const stayedUnscanned = hidden.url === url && hidden.status === 'complete' && hidden.active === false && !scanned;
			record('background-tab-load (no scan expected until active)', stayedUnscanned, { scanned, ...summarize(hidden, !stayedUnscanned) });
		}

		const matchesFixture = (result: Awaited<ReturnType<typeof waitForResults>>, expectedUrl: string) => !result.timedOut && result.state.url === expectedUrl
			&& result.state.snapshotUrl === expectedUrl && result.state.names.includes('Docusaurus') && Boolean(result.state.badge);
		const activatedAt = Date.now();
		await activate(tab.id);
		const shown = await waitForResults(tab.id, activatedAt, { url, expect: ['Docusaurus'] });
		const scannedAfterActivation = matchesFixture(shown, url);
		if (checkInactiveTab) {
			record('background-tab-then-activated', scannedAfterActivation, summarize(shown.state, !scannedAfterActivation));
		}

		if (checkSpaNavigation && !scannedAfterActivation) {
			record('spa-pushState', false, { phase: 'scan-before-navigation', ...summarize(shown.state, true) });
		} else if (checkSpaNavigation) {
			const changedAt = Date.now();
			const pushedUrl = `${origin}/spa.html?route=2`;
			await ext(`async (id) => { await browser.scripting.executeScript({ target: { tabId: id }, world: 'MAIN', func: () => window.go('/spa.html?route=2') }); }`, tab.id);
			await delay(1500);
			const afterPush = await tabState(tab.id, changedAt);
			const recovered = await waitForResults(tab.id, changedAt, { url: pushedUrl, expect: ['Docusaurus'], timeoutMs: 15_000 });
			const replacedSnapshot = matchesFixture(recovered, pushedUrl);
			record('spa-pushState', replacedSnapshot, {
				expectedUrl: pushedUrl,
				badgeRightAfter: afterPush.badge,
				...summarize(recovered.state, !replacedSnapshot),
				timedOut: Boolean(recovered.timedOut),
			});
		}
	}

	if (want('real-sites')) {
		for (const url of ['https://example.com/', 'https://wordpress.org/', 'https://react.dev/']) {
			const since = Date.now();
			await go(wpTab.id, url);
			const loaded = await waitForResults(wpTab.id, since, { url, timeoutMs: 45_000 });
			record(`real-site ${url}`, !loaded.timedOut, summarize(loaded.state, loaded.timedOut));
		}
	}

	if (want('busy-page')) {
		const since = Date.now();
		await go(wpTab.id, `${origin}/busy.html`);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/busy.html`, timeoutMs: 40_000, expect: ['WordPress'] });
		record('busy-main-thread-page', !loaded.timedOut, summarize(loaded.state, loaded.timedOut));
	}

	if (want('navigate-mid-scan')) {
		const since = Date.now();
		await go(wpTab.id, 'https://react.dev/');
		await delay(900);
		await ext(`async (id, url) => { await browser.tabs.update(id, { url }); }`, wpTab.id, `${origin}/wp.html?mid=1`);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/wp.html?mid=1`, expect: ['WordPress'] });
		record('navigate-mid-scan', !loaded.timedOut && Boolean(loaded.state.url?.includes('mid=1')), summarize(loaded.state, loaded.timedOut));
	}

	if (want('close-mid-scan')) {
		// A storage transition can lag the worker, so even running then canceled
		// cannot show that matching was still active at the moment of closure.
		record('close-tab-mid-scan', context.closeMidScanRequired ? false : null, {
			outcome: 'inconclusive',
			reason: 'active-matcher-witness-unavailable',
		});
	}

	if (want('idle-wake')) {
		const idleMs = context.idleMs;
		const before = await hooks.backgroundState?.();
		const memoryBefore = await hooks.memory?.();
		const idleStart = Date.now();
		let suspended: { state: string; timedOut?: boolean };
		if (before !== undefined) {
			suspended = await waitFor(async () => {
				const state = await hooks.backgroundState!();
				return { done: state !== 'running', state };
			}, idleMs + 40_000, 1_000);
		} else {
			// The browser cannot report the page state. Wait past its idle
			// timeout without touching the extension; a restart shows up as a
			// new background start once the next scan wakes it.
			await delay(idleMs + 10_000);
			suspended = { state: 'unknown (inferred from restart below)' };
		}
		const memoryIdle = await hooks.memory?.();
		const since = Date.now();
		await go(wpTab.id, `${origin}/wp.html?wake=1`);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/wp.html?wake=1`, expect: ['WordPress'] });
		const after = await hooks.backgroundState?.();
		const restarts = await backgroundStarts(idleStart);
		record('event-page-idle-unload-then-scan', !loaded.timedOut && !suspended.timedOut, {
			backgroundBefore: before, backgroundAfterIdle: suspended.state, backgroundAfterScan: after, backgroundStartsAfterIdle: restarts,
			memoryBefore, memoryIdle, memoryAfterScan: await hooks.memory?.(),
			...summarize(loaded.state, loaded.timedOut),
		});
	}

	if (want('panel-page')) {
		if (!session || !hooks.openExtensionTab || !hooks.ensureControl) throw new Error('Panel verification requires a session and extension-page controls.');
		const since = Date.now();
		const handle = await hooks.openExtensionTab(`panel.html?tab=${wpTab.id}`);
		await delay(6000);
		await session.switchTo(handle);
		const text = await session.exec('return document.body.innerText.slice(0, 1500)');
		const state = await tabState(wpTab.id, since);
		record('full-page-panel', /WordPress/.test(text) && !/CONTENT_SCRIPT_UNAVAILABLE/.test(text), { text: text.replace(/\s+/g, ' ').slice(0, 400), problems: problems(state).slice(0, 6) });
		// tabState runs on the control page. Reselect the panel before closing it.
		await session.switchTo(handle);
		await session.close();
		await hooks.ensureControl();
	}

	if (want('reinstall') && hooks.reinstall) {
		const since = Date.now();
		await hooks.reinstall();
		const permissionsAfter = await ext(`async () => ({
			origins: (await browser.permissions.getAll()).origins,
			local: await browser.permissions.contains({ origins: ['http://127.0.0.1/*'] }),
		})`);
		console.log('permissions after reinstall', JSON.stringify(permissionsAfter));
		// Old pages may keep the previous build's content script world; this load must re-inject.
		await go(wpTab.id, `${origin}/wp.html?reinstalled=1`);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/wp.html?reinstalled=1`, expect: ['WordPress'] });
		record('reinstall-with-open-tabs-then-activate', !loaded.timedOut, { permissionsAfter, ...summarize(loaded.state, loaded.timedOut) });
	}

	if (want('restricted')) {
		for (const url of hooks.restrictedUrls ?? []) {
			const since = Date.now();
			const tab = await ext(`async (windowId, url) => browser.tabs.create({ windowId, url, active: true })`, mainWindowId, url);
			await delay(8000);
			const state = await tabState(tab.id, since);
			const direct = await ext(`async (id) => { try { await browser.scripting.executeScript({ target: { tabId: id }, func: () => 1 }); return 'injected'; } catch (e) { return String(e.message || e); } }`, tab.id);
			record(`restricted-page ${url}`, true, { note: 'informational: what the user sees', executeScriptError: direct, ...summarize(state, true) });
			await ext(`async (id) => { await browser.tabs.remove(id); }`, tab.id).catch(() => undefined);
		}
		await activate(wpTab.id);
	}

	if (want('heavy')) {
		for (const url of (process.env.HEAVY_URLS ?? 'https://en.wikipedia.org/wiki/United_States,https://github.com/mozilla/gecko-dev').split(',')) {
			const since = Date.now();
			await go(wpTab.id, url);
			const loaded = await waitForResults(wpTab.id, since, { url, timeoutMs: 90_000 });
			record(`heavy-page ${url}`, !loaded.timedOut && problems(loaded.state).length === 0, summarize(loaded.state, loaded.timedOut));
		}
	}

	if (want('history')) {
		const since = Date.now();
		await go(wpTab.id, `${origin}/wp.html?h=1`);
		await waitForResults(wpTab.id, since, { url: `${origin}/wp.html?h=1`, expect: ['WordPress'] });
		await ext(`async (id, url) => { await browser.tabs.update(id, { url }); }`, wpTab.id, `${origin}/spa.html?h=2`);
		await waitForResults(wpTab.id, since, { url: `${origin}/spa.html?h=2` });
		const back = Date.now();
		await ext(`async (id) => { await browser.tabs.goBack(id); }`, wpTab.id);
		const restored = await waitForResults(wpTab.id, back, { url: `${origin}/wp.html?h=1`, expect: ['WordPress'] });
		record('history-back (bfcache)', !restored.timedOut && problems(restored.state).length === 0, summarize(restored.state, restored.timedOut));
	}

	if (want('nav-loop')) {
		const urls = [`${origin}/wp.html`, 'https://example.com/', `${origin}/busy.html`, 'https://wordpress.org/', `${origin}/spa.html`, 'https://react.dev/'];
		const rounds = context.stressRounds;
		const failures = [];
		let ok = 0;
		for (let i = 0; i < rounds; i++) {
			const url = `${urls[i % urls.length]}${urls[i % urls.length]!.includes('?') ? '&' : '?'}r=${i}`;
			const since = Date.now();
			await go(wpTab.id, url);
			const loaded = await waitForResults(wpTab.id, since, { url, timeoutMs: 40_000 });
			const bad = problems(loaded.state);
			if (loaded.timedOut || bad.length) failures.push({ url, timedOut: Boolean(loaded.timedOut), problems: bad.slice(0, 4), contentRuntime: summarize(loaded.state, loaded.timedOut).contentRuntime });
			else ok++;
		}
		record(`nav-loop x${rounds}`, failures.length === 0, { ok, failures });
	}

	if (want('reload-storm')) {
		// Minimal reproduction from the stress runs: navigate the active tab, then
		// reload it a few times quickly. The last document must still get results
		// without the user switching away and back.
		const failures = [];
		for (let round = 0; round < 8; round++) {
			const url = `${origin}/ghost.html?storm=${round}`;
			const since = Date.now();
			await ext(`async (id, url, gaps) => {
				await browser.tabs.update(id, { url, active: true });
				for (const gap of gaps) {
					await new Promise((r) => setTimeout(r, gap));
					browser.tabs.reload(id).catch(() => undefined);
				}
			}`, wpTab.id, url, [120, 70, 130, 150].slice(0, 1 + (round % 4)));
			const loaded = await waitForResults(wpTab.id, since, { url, expect: ['Ghost'], timeoutMs: 25_000 });
			if (loaded.timedOut) failures.push({ round, reloads: 1 + (round % 4), ...summarize(loaded.state, true) });
		}
		record('reload-storm-then-wait', failures.length === 0, { rounds: 8, failures });
	}

	if (want('spa-self-navigate')) {
		// An app that changes its URL with pushState right after it loads (a
		// redirect to /home, a router normalizing the path). The user opens it
		// and waits; nothing else happens.
		const since = Date.now();
		await go(wpTab.id, `${origin}/spa-rewrite.html?views=2&every=300`);
		await delay(3000);
		const loaded = await waitForResults(wpTab.id, since, { url: `${origin}/spa-rewrite.html?view=2`, expect: ['Astro'], timeoutMs: 20_000 });
		record('spa-self-navigate-after-load', !loaded.timedOut, summarize(loaded.state, loaded.timedOut));
	}

	if (want('stress')) {
		// Heavy random use; runs only when named in --only.
		await stress.verify(harness, context);
	}
	if (want('permission-revoked')) await verifyPermissions(harness, origin, wpTab, go);

}
