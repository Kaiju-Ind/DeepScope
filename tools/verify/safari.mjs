#!/usr/bin/env node
// Drive a real Safari (or Safari Technology Preview) with the built DeepScope
// extension and run the same scenarios as firefox.mjs.
// See tools/verify/README.md for usage and the one-time Safari settings.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { startFixtureServer } from './fixtures.mjs';
import { watchInterrupts } from './interrupts.mjs';
import { findSafariPage, parseSafariBase, safariControlBase } from './safari/control.mjs';
import { probeRegistryWorker, probeStorageLimit } from './safari/diagnostics.mjs';
import { asyncScript, createHarness, runScenarios } from './scenarios.mjs';
import { startDriver } from './webdriver/driver.mjs';
import { WebDriverError } from './webdriver/protocol.mjs';
import { Session } from './webdriver/session.mjs';

const STP_DRIVER = '/Applications/Safari Technology Preview.app/Contents/MacOS/safaridriver';
const SCENARIO_SCRIPT_TIMEOUT_MS = 180_000;
const FIXTURE_DISCOVERY_TIMEOUT_MS = 12_000;

const { values: options } = parseArgs({
	options: {
		extension: { type: 'string', default: '.output/safari-mv3' },
		stp: { type: 'boolean', default: false },
		driver: { type: 'string' },
		'base-url': { type: 'string' },
		'check-only': { type: 'boolean', default: false },
		diagnose: { type: 'boolean', default: false },
		only: { type: 'string' },
		// WebKit unloads idle background content after 30 s
		// (WebExtensionContext::scheduleBackgroundContentToUnload).
		'idle-timeout': { type: 'string', default: '30000' },
		'stress-rounds': { type: 'string', default: '12' },
		seed: { type: 'string' },
		minutes: { type: 'string' },
		quick: { type: 'boolean', default: false },
		tabs: { type: 'string' },
		windows: { type: 'string' },
		'no-real': { type: 'boolean', default: false },
		'no-idle': { type: 'boolean', default: false },
		out: { type: 'string' },
		port: { type: 'string', default: '4445' },
	},
});

const workDir = mkdtempSync(join(tmpdir(), 'deepscope-verify-safari-'));
const extensionDir = resolve(options.extension);
if (!existsSync(join(extensionDir, 'manifest.json'))) throw new Error(`No build at ${extensionDir}; run wxt build -b safari`);

// Results recorded before the control page exists; the harness adds the rest.
const staticResults = [];
let harness;
/** Retain and print a static Safari artifact result separately from browser scenario results. */
function recordStatic(scenario, pass, details) {
	staticResults.push({ scenario, pass, ...details });
	console.log(`${pass ? 'PASS' : 'FAIL'} ${scenario} ${JSON.stringify(details).slice(0, 600)}`);
}
/** Write combined static and browser results and derive failure status unless the caller supplies an explicit exit code. */
function finish(code) {
	const out = options.out ?? join(workDir, 'results.json');
	const all = [...staticResults, ...(harness?.results ?? [])];
	writeFileSync(out, JSON.stringify(all, null, 2));
	console.log(`results: ${out}`);
	process.exitCode = code ?? (all.some((r) => r.pass === false) ? 1 : 0);
}

// Checks that need no browser: what Safari will make of the build.
const manifest = JSON.parse(readFileSync(join(extensionDir, 'manifest.json'), 'utf8'));
recordStatic('manifest-background-page', Array.isArray(manifest.background?.scripts) && !manifest.background?.service_worker, {
	note: 'Safari needs a background page: a service worker cannot construct the matcher Workers',
	background: manifest.background,
});
recordStatic('manifest-no-persistent-key', !('persistent' in (manifest.background ?? {})), {
	note: 'WebKit treats V3 background pages as non-persistent; the packager warns about the key',
});
try {
	const output = execFileSync('xcrun', ['safari-web-extension-packager', extensionDir, '--project-location', join(workDir, 'xcode'),
		'--app-name', 'DeepScope', '--bundle-identifier', 'dev.openarsenal.DeepScope', '--macos-only', '--swift',
		'--no-open', '--no-prompt', '--copy-resources', '--force'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	const warnings = output.split('\n').filter((line) => /^Warning|^\t\S/.test(line));
	recordStatic('safari-web-extension-packager', warnings.length === 0, { warnings });
} catch (error) {
	recordStatic('safari-web-extension-packager', false, { error: String(error.stderr || error.message).slice(0, 600) });
}
if (options['check-only']) {
	finish();
	process.exit();
}

const driverPath = options.driver ?? (options.stp ? STP_DRIVER : '/usr/bin/safaridriver');
const browserName = options.stp ? 'Safari Technology Preview' : 'safari';
// Acquire inside the scenario owner and retain each resource before the next step.
let fixtures;
let driver;
let session;
let origin;
let failureStage = 'driver';
let ownerExitCode;
let extensionId;
const manualBase = options['base-url'] === undefined ? undefined : parseSafariBase(options['base-url']);
let controlHandle;
// WebDriver returns Safari's composed extension identifier, not the
// per-install UUID that safari-web-extension:// URLs use, and Safari refuses
// WebDriver navigation to those URLs (WebKit bug 252112). The driver installs
// a copy whose background also runs verify-probe-bg.js: once per browser
// session it opens options.html with that install's probe ID. The page is
// the control page, and its URL carries the UUID. Nothing else changes.
/** Prepare a separate diagnostic copy and archive for this installation. */
function prepareInstall() {
	const probeId = randomUUID();
	const installDir = join(workDir, `safari-mv3-probe-${probeId}`);
	const zip = join(workDir, `deepscope-${probeId}.zip`);
	cpSync(extensionDir, installDir, { recursive: true });
	const probeManifest = JSON.parse(readFileSync(join(installDir, 'manifest.json'), 'utf8'));
	probeManifest.background.scripts = [...probeManifest.background.scripts, 'verify-probe-bg.js'];
	writeFileSync(join(installDir, 'manifest.json'), JSON.stringify(probeManifest, null, 2));
	// Checks whether a worker can fetch packaged registry shards, as the matcher worker does.
	writeFileSync(join(installDir, 'verify-worker-probe.js'), `self.onmessage = async () => {
	const out = { href: location.href, origin: location.origin };
	for (const [label, base] of [['origin', location.origin + '/'], ['href', location.href]]) {
		try {
			const url = new URL('kaiju-deepscope-registry/registry.kind.dom.json', base).toString();
			const response = await fetch(url);
			out[label] = { url, ok: response.ok, status: response.status };
		} catch (error) {
			out[label] = { error: String(error) };
		}
	}
	postMessage(out);
};
`);
	writeFileSync(join(installDir, 'verify-probe-bg.js'), `(async () => {
	const api = globalThis.browser ?? globalThis.chrome;
	const key = 'verify:probe-opened';
	if ((await api.storage.session.get(key))[key]) return;
	const url = api.runtime.getURL('options.html?verify-probe=${probeId}');
	// Windows the extension creates are not WebDriver windows, so open a tab
	// in the focused one: the driver focuses a window it made for this.
	await api.tabs.create({ url, active: true });
	await api.storage.session.set({ [key]: true });
})();
`);
	execFileSync('zip', ['-qr', zip, '.'], { cwd: installDir });
	return { installDir, zip, probeId };
}

/**
 * Install the build with the W3C "Web Extensions" classic command
 * (`POST /session/{id}/webextension`, Safari 26+ on macOS). The draft spec is
 * inconsistent about the key that carries a path, so both are tried; the
 * archive and base64 forms are fallbacks.
 */
async function installExtension({ installDir, zip }) {
	const attempts = [
		{ type: 'path', path: installDir },
		{ type: 'path', value: installDir },
		{ type: 'archivePath', path: zip },
		{ type: 'archivePath', value: zip },
		{ type: 'base64' },
	];
	const errors = [];
	for (const attempt of attempts) {
		const body = attempt.type === 'base64' ? { ...attempt, value: readFileSync(zip).toString('base64') } : attempt;
		const used = { type: body.type, key: 'path' in body ? 'path' : 'value' };
		let value;
		try { value = await session.cmd('POST', '/webextension', body); }
		catch (error) {
			if (!(error instanceof WebDriverError)) {
				throw new Error('Safari extension installation outcome is unknown. End the session before retrying.', { cause: error });
			}
			const code = error.webdriver.error;
			errors.push({ ...used, error: code, message: error.webdriver.message });
			if (/unknown command|unknown method/i.test(code)) break;
			// These explicit rejections allow another request shape without duplicating an uncertain install.
			if (code === 'invalid argument' || code === 'unsupported operation') continue;
			throw new Error(`Safari extension installation failed: ${error.webdriver.message || code}`, { cause: error });
		}
		const id = typeof value === 'string' ? value : value?.extension ?? value?.id ?? value?.extensionId;
		return { id: typeof id === 'string' && id.trim() ? id : undefined, raw: value, used, errors };
	}
	return { id: undefined, errors };
}

/** Discover the control page from this installation, including one opened during the install request. */
async function discoverControl(host, previousHandles, probeId) {
	const control = await findSafariPage(session, (url) => safariControlBase(url, { probeId }), {
		exclude: previousHandles,
		attempts: 80,
		signal: interruption.signal,
		async wake(attempt) {
			// A tab event wakes Safari's non-persistent background when it has not started.
			if (attempt % 12 === 0) {
				await session.switchTo(host);
				await session.navigate(`${origin}/plain.html?wake=${attempt}`);
			}
		},
	});
	if (!control) throw new Error('Safari installed DeepScope but its diagnostic options page never appeared in the WebDriver session. Inspect the driver log and extension permissions.');
	controlHandle = control.handle;
}

/** Own the installation identity before any later browser action can fail. */
async function installAndDiscoverControl(artifact) {
	const host = await session.newWindow('window');
	await session.switchTo(host);
	const previousHandles = new Set(await session.handles());
	const install = await installExtension(artifact);
	extensionId = install.id;
	record('webdriver-install-extension', Boolean(extensionId), install);
	if (!extensionId) throw new Error('Safari WebDriver did not return an installation ID. Inspect the recorded errors and use a Safari driver with Web Extensions support.');
	await discoverControl(host, previousHandles, artifact.probeId);
}

/** Run `body` (an async function source) inside the extension's control page. */
async function ext(body, ...args) {
	await session.switchTo(controlHandle);
	const value = await session.execAsync(asyncScript(body), args);
	if (!value.ok) throw new Error(`extension script failed: ${value.e}`);
	return value.v;
}

/** Open the requested page via extension APIs and adopt only its exact new WebDriver handle. */
async function openExtensionTab(path, type = 'tab') {
	const before = new Set(await session.handles());
	const url = await ext(`async (path, type) => {
		const url = browser.runtime.getURL(path);
		if (type === 'window') await browser.windows.create({ url, focused: false });
		else await browser.tabs.create({ url, active: true });
		return url;
	}`, path, type);
	if (typeof url !== 'string') throw new Error(`Safari did not return the URL of extension page ${path}.`);
	const page = await findSafariPage(session, (actual) => actual === url, {
		exclude: before, attempts: 60, interval: 200, signal: interruption.signal,
	});
	if (!page) throw new Error(`Extension page ${path} did not appear in the Safari WebDriver session.`);
	return page.handle;
}

/** Restore control after the scenario changes focus. */
async function ensureControl() {
	if (!controlHandle || !(await session.handles()).includes(controlHandle)) {
		throw new Error('The Safari options control page closed. Restart the verification run to acquire it again.');
	}
	await session.switchTo(controlHandle);
}

harness = createHarness(ext);
const { record } = harness;
// Long and write-heavy scenarios run only when selected by name.
const selectedScenarios = options.only?.split(',');
const installOnlyScenarios = new Set(['preinstall', 'reinstall', 'permission-revoked', 'storage-limit']);
const want = (name) => (!manualBase || !installOnlyScenarios.has(name))
	&& (selectedScenarios ? selectedScenarios.includes(name) : !['stress', 'storage-limit'].includes(name));
const stressOptions = {
	seed: options.seed,
	minutes: options.minutes,
	quick: options.quick,
	tabs: options.tabs,
	windows: options.windows,
	real: !options['no-real'],
	...(options['no-idle'] ? { idle: false } : {}),
};
const interruption = watchInterrupts();

try {
	if (manualBase && selectedScenarios?.some((name) => installOnlyScenarios.has(name))) {
		throw new Error(`These scenarios require an automatic installation: ${selectedScenarios.filter((name) => installOnlyScenarios.has(name)).join(', ')}. Run without --base-url.`);
	}
	fixtures = await startFixtureServer();
	origin = fixtures.origin;
	driver = await startDriver(driverPath, ['--port', options.port, ...(options.diagnose ? ['--diagnose'] : [])], {
		port: Number(options.port),
		logPath: join(workDir, 'safaridriver.log'),
		signal: interruption.signal,
	});
	console.log(`work dir: ${workDir}\nfixtures: ${origin}\ndriver: ${driverPath}`);
	failureStage = 'session';
	session = await Session.create(driver, { alwaysMatch: { browserName } }, { signal: interruption.signal });
	failureStage = 'driver';
	await session.setTimeouts({ script: SCENARIO_SCRIPT_TIMEOUT_MS, pageLoad: 30_000 });
	const artifact = manualBase ? undefined : prepareInstall();
	const mainHandle = await session.handle();
	console.log('session', session.id, JSON.stringify(session.capabilities).slice(0, 300));

	// Tabs open before the extension is installed. The content script is
	// runtime injected, so nothing is in those pages until the background injects it.
	await session.navigate(`${origin}/wp.html`);
	const preHandle = await session.newWindow('tab');
	await session.switchTo(preHandle);
	// Both pre-install tabs are controlled fixtures, so local scenarios do not
	// depend on an external site's availability or certificate chain.
	await session.navigate(`${origin}/spa.html`);
	await session.switchTo(mainHandle);

	const installedAt = Date.now();
	if (manualBase) {
		const control = await findSafariPage(session, (url) => safariControlBase(url, { manualBase }));
		if (!control) {
			throw new Error(`No options page matched ${manualBase} in this Safari WebDriver session. Safari keeps normal browsing windows separate from automation. Run without --base-url for an automatic installation.`);
		}
		controlHandle = control.handle;
		record('webdriver-control-page', true, { mode: 'existing', extensionBase: control.value });
	} else {
		await installAndDiscoverControl(artifact);
	}
	await ensureControl();

	const permissions = await ext(`async () => ({
		baseUrl: browser.runtime.getURL('/'),
		all: await browser.permissions.getAll(),
		example: await browser.permissions.contains({ origins: ['https://example.com/*'] }),
		local: await browser.permissions.contains({ origins: ['http://127.0.0.1/*'] }),
		autoScan: (await browser.storage.local.get('kaiju-deepscope.settings.auto-scan-enabled.v1')),
	})`);
	console.log('permissions', JSON.stringify(permissions));
	// Safari asks the user before an extension may read a site, even with
	// host_permissions; without the grant no scenario can pass.
	// Safari Technology Preview reports no granted origins for a WebDriver
	// install, yet the scenarios still inject and scan (checked November 2026),
	// so this is informational; the scenarios show whether access works.
	record('host-access-granted', true, { note: 'informational: if scans fail, Safari > Settings > Extensions > DeepScope > "Always Allow on Every Website"', granted: Boolean(permissions.local && permissions.example), ...permissions });
	if (!manualBase) {
		const workerFetch = await ext(`async () => {
			const probeWorker = ${probeRegistryWorker};
			const page = await fetch(browser.runtime.getURL('kaiju-deepscope-registry/registry.kind.dom.json')).then(
				(r) => ({ ok: r.ok, status: r.status }),
				(error) => ({ error: String(error) }),
			);
			const url = browser.runtime.getURL('verify-worker-probe.js');
			return {
				page,
				pageOrigin: location.origin,
				classic: await probeWorker(url, 'classic'),
				module: await probeWorker(url, 'module'),
			};
		}`).catch((error) => ({ error: String(error) }));
		record('safari-worker-fetch', true, { note: 'informational: can a worker fetch packaged registry shards (the matcher worker must)', ...workerFetch });
	}
	if (want('storage-limit')) {
		// Bound the storage.local enumeration probe and remove only this run's keys.
		const limit = await ext(`async (runId) => {
			const probe = ${probeStorageLimit};
			return probe(browser.storage.local, runId);
		}`, randomUUID());
		record('storage-get-all-limit', !limit.cleanupError, { note: 'informational except cleanup failures', ...limit });
	}

	// Bound the script in Safari itself so a stalled tab query reaches teardown promptly.
	failureStage = 'fixture-discovery';
	await session.setTimeouts({ script: FIXTURE_DISCOVERY_TIMEOUT_MS });
	const needsPreinstallTab = want('preinstall');
	const { wpTab, preinstallTab } = await ext(`async (wpUrl, preinstallUrl) => {
		const findFixture = async (expectedUrl) => {
			const { protocol, hostname, pathname } = new URL(expectedUrl);
			// Match patterns need only the host and path. Exact equality also checks the
			// fixture server's ephemeral port and rejects query or fragment variants.
			const tabs = await browser.tabs.query({ url: protocol + '//' + hostname + pathname });
			const tab = tabs.find((candidate) => candidate.url === expectedUrl);
			if (tab) return { id: tab.id, windowId: tab.windowId };
		};
		const [wpTab, preinstallTab] = await Promise.all([
			findFixture(wpUrl),
			preinstallUrl ? findFixture(preinstallUrl) : undefined,
		]);
		return { wpTab, preinstallTab };
	}`, `${origin}/wp.html`, needsPreinstallTab ? `${origin}/spa.html` : null);
	if (!wpTab || (needsPreinstallTab && !preinstallTab)) {
		throw new Error('Safari did not expose the required local fixture tabs to the extension.');
	}

	await session.setTimeouts({ script: SCENARIO_SCRIPT_TIMEOUT_MS });
	failureStage = 'driver';

	await runScenarios(session, harness, {
		origin,
		installedAt,
		wpTab,
		preinstallTab,
		want,
		closeMidScanRequired: selectedScenarios?.includes('close-mid-scan'),
		idleMs: Number(options['idle-timeout']),
		stressRounds: Number(options['stress-rounds']),
		stress: stressOptions,
		hooks: {
			// Safari exposes no background state or process memory to WebDriver;
			// the idle-wake scenario infers an unload from a background restart.
			openExtensionTab,
			ensureControl,
			reinstall: !manualBase ? async () => {
				await session.cmd('DELETE', `/webextension/${encodeURIComponent(extensionId)}`);
				extensionId = undefined;
				controlHandle = undefined;
				await installAndDiscoverControl(prepareInstall());
			} : undefined,
			// Pages where Safari does not run extension scripts.
			restrictedUrls: ['https://apps.apple.com/us/app/xcode/id497799835', 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf'],
		},
	});
} catch (error) {
	if (failureStage === 'session') {
		const message = String(error.webdriver?.message ?? error.message);
		const automationOff = /allow remote automation/i.test(message);
		recordStatic('session', false, {
			error: message,
			...(automationOff ? {
				ownerAction: options.stp
					? 'Safari Technology Preview > Settings > Advanced: "Show features for web developers"; then Settings > Developer: "Allow remote automation" (or run once: "/Applications/Safari Technology Preview.app/Contents/MacOS/safaridriver" --enable, which asks for an admin password)'
					: 'Safari > Settings > Advanced: "Show features for web developers"; then Settings > Developer: "Allow remote automation" (or run once: safaridriver --enable, which asks for an admin password)',
			} : {}),
		});
		// 2 remains a browser setting that only the owner can change.
		ownerExitCode = automationOff ? 2 : 1;
	} else {
		record(failureStage, false, { error: String(error.stack ?? error), ...(error.diagnostics ? { diagnostics: error.diagnostics } : {}) });
	}
} finally {
	// A blocked fixture query makes another control-page script a poor use of the cleanup budget.
	if (failureStage !== 'fixture-discovery' && session && controlHandle && process.env.VERIFY_VERBOSE) {
		const errors = await harness.errorRecords().catch((error) => [String(error)]);
		console.log('journal errors and warnings (newest first):', JSON.stringify(errors, null, 1).slice(0, 12_000));
	}
	for (const [name, dispose] of [
		// Removal is cleanup of a known remote resource, so it uses the live
		// driver rather than the canceled ordinary-work signal in Session.cmd.
		['extension', extensionId && (() => driver.request('DELETE', `/session/${encodeURIComponent(session.id)}/webextension/${encodeURIComponent(extensionId)}`, undefined, { timeoutMs: 5_000 }))],
		['session', session && (() => session.quit())],
		['driver', driver && (() => driver.close())],
		['fixtures', fixtures && (() => fixtures.close())],
	]) {
		if (!dispose) continue;
		try { await dispose(); }
		catch (error) { record(`${name}-cleanup`, false, { error: String(error.stack ?? error) }); }
	}
	interruption.close();
	console.log(`safaridriver log: ${join(workDir, 'safaridriver.log')}${options.diagnose ? ' (diagnostics: ~/Library/Logs/com.apple.WebDriver/)' : ''}`);
	finish(interruption.exitCode ?? ownerExitCode);
}
