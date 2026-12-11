#!/usr/bin/env node
// Drive a real Safari (or Safari Technology Preview) with the built DeepScope
// extension and run the same scenarios as firefox.ts.
// See tools/verify/README.md for usage and the one-time Safari settings.
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { read as readOptions } from './safari/options.ts';
import { inspect as inspectArtifact } from './safari/artifact.ts';
import { create as createReport } from './safari/report.ts';
import * as extension from './safari/extension.ts';
import * as failures from './errors.ts';

import { startFixtureServer } from './fixtures.ts';
import { watchInterrupts } from './interrupts.ts';
import { findSafariPage, parseSafariBase, safariControlBase } from './safari/control.ts';
import { inspect as inspectDiagnostics } from './safari/diagnostics.ts';
import { asyncScript, createHarness, runScenarios } from './scenarios.ts';
import { startDriver } from './webdriver/driver.ts';
import { Session } from './webdriver/session.ts';

const STP_DRIVER = '/Applications/Safari Technology Preview.app/Contents/MacOS/safaridriver';
const SCENARIO_SCRIPT_TIMEOUT_MS = 180_000;
const FIXTURE_DISCOVERY_TIMEOUT_MS = 12_000;

const options = readOptions();

const workDir = mkdtempSync(join(tmpdir(), 'deepscope-verify-safari-'));
const extensionDir = resolve(options.extension);
if (!existsSync(join(extensionDir, 'manifest.json'))) throw new Error(`No build at ${extensionDir}; run wxt build -b safari`);

// The final report reads browser results after all acquired resources are closed.
let harness: ReturnType<typeof createHarness> | undefined;
const { record: recordStatic, finish } = createReport(options.out ?? join(workDir, 'results.json'), () => harness?.results ?? []);
inspectArtifact(extensionDir, workDir, recordStatic);
if (options['check-only']) {
	finish();
	process.exit();
}

const driverPath = options.driver ?? (options.stp ? STP_DRIVER : '/usr/bin/safaridriver');
const browserName = options.stp ? 'Safari Technology Preview' : 'safari';
// Acquire inside the scenario owner and retain each resource before the next step.
let fixtures: Awaited<ReturnType<typeof startFixtureServer>> | undefined;
let driver: Awaited<ReturnType<typeof startDriver>> | undefined;
let session: Session | undefined;
let origin: string;
let failureStage = 'driver';
let ownerExitCode: number | undefined;
let extensionId: string | undefined;
const manualBase = options['base-url'] === undefined ? undefined : parseSafariBase(options['base-url']);
let controlHandle: string | undefined;

/** Discover the control page from this installation, including one opened during the install request. */
async function discoverControl(host: string, previousHandles: Set<string>, probeId: string) {
	const control = await findSafariPage(session!, (url) => safariControlBase(url, { probeId }), {
		exclude: previousHandles,
		attempts: 80,
		signal: interruption.signal,
		async wake(attempt) {
			// A tab event wakes Safari's non-persistent background when it has not started.
			if (attempt % 12 === 0) {
				await session!.switchTo(host);
				await session!.navigate(`${origin}/plain.html?wake=${attempt}`);
			}
		},
	});
	if (!control) throw new Error('Safari installed DeepScope but its diagnostic options page never appeared in the WebDriver session. Inspect the driver log and extension permissions.');
	controlHandle = control.handle;
}

/** Own the installation identity before any later browser action can fail. */
async function installAndDiscoverControl(artifact: ReturnType<typeof extension.prepare>) {
	const host = await session!.newWindow('window');
	await session!.switchTo(host);
	const previousHandles = new Set(await session!.handles());
	const install = await extension.install(session!, artifact);
	extensionId = install.id;
	record('webdriver-install-extension', Boolean(extensionId), install);
	if (!extensionId) throw new Error('Safari WebDriver did not return an installation ID. Inspect the recorded errors and use a Safari driver with Web Extensions support.');
	await discoverControl(host, previousHandles, artifact.probeId);
}

/** Run `body` (an async function source) inside the extension's control page. */
async function ext(body: string, ...args: unknown[]) {
	await session!.switchTo(controlHandle!);
	const value = await session!.execAsync(asyncScript(body), args);
	if (!value.ok) throw new Error(`extension script failed: ${value.e}`);
	return value.v;
}

/** Open the requested page via extension APIs and adopt only its exact new WebDriver handle. */
async function openExtensionTab(path: string, type = 'tab') {
	const before = new Set(await session!.handles());
	const url = await ext(`async (path, type) => {
		const url = browser.runtime.getURL(path);
		if (type === 'window') await browser.windows.create({ url, focused: false });
		else await browser.tabs.create({ url, active: true });
		return url;
	}`, path, type);
	if (typeof url !== 'string') throw new Error(`Safari did not return the URL of extension page ${path}.`);
	const page = await findSafariPage(session!, (actual) => actual === url, {
		exclude: before, attempts: 60, interval: 200, signal: interruption.signal,
	});
	if (!page) throw new Error(`Extension page ${path} did not appear in the Safari WebDriver session.`);
	return page.handle;
}

/** Restore control after the scenario changes focus. */
async function ensureControl() {
	if (!controlHandle || !(await session!.handles()).includes(controlHandle)) {
		throw new Error('The Safari options control page closed. Restart the verification run to acquire it again.');
	}
	await session!.switchTo(controlHandle!);
}

harness = createHarness(ext);
const { record } = harness;
// Long and write-heavy scenarios run only when selected by name.
const selectedScenarios = options.only?.split(',');
const installOnlyScenarios = new Set(['preinstall', 'reinstall', 'permission-revoked', 'storage-limit']);
const want = (name: string) => (!manualBase || !installOnlyScenarios.has(name))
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
	await session!.setTimeouts({ script: SCENARIO_SCRIPT_TIMEOUT_MS, pageLoad: 30_000 });
	const artifact = manualBase ? undefined : extension.prepare(extensionDir, workDir);
	const mainHandle = await session!.handle();
	console.log('session', session!.id, JSON.stringify(session!.capabilities).slice(0, 300));

	// Tabs open before the extension is installed. The content script is
	// runtime injected, so nothing is in those pages until the background injects it.
	await session!.navigate(`${origin}/wp.html`);
	const preHandle = await session!.newWindow('tab');
	await session!.switchTo(preHandle);
	// Both pre-install tabs are controlled fixtures, so local scenarios do not
	// depend on an external site's availability or certificate chain.
	await session!.navigate(`${origin}/spa.html`);
	await session!.switchTo(mainHandle);

	const installedAt = Date.now();
	if (manualBase) {
		const control = await findSafariPage(session!, (url) => safariControlBase(url, { manualBase }));
		if (!control) {
			throw new Error(`No options page matched ${manualBase} in this Safari WebDriver session. Safari keeps normal browsing windows separate from automation. Run without --base-url for an automatic installation.`);
		}
		controlHandle = control.handle;
		record('webdriver-control-page', true, { mode: 'existing', extensionBase: control.value });
	} else {
		await installAndDiscoverControl(artifact!);
	}
	await ensureControl();

	await inspectDiagnostics(ext, record, { automatic: !manualBase, storageLimit: want('storage-limit') });

	// Bound the script in Safari itself so a stalled tab query reaches teardown promptly.
	failureStage = 'fixture-discovery';
	await session!.setTimeouts({ script: FIXTURE_DISCOVERY_TIMEOUT_MS });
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

	await session!.setTimeouts({ script: SCENARIO_SCRIPT_TIMEOUT_MS });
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
				await session!.cmd('DELETE', `/webextension/${encodeURIComponent(extensionId!)}`);
				extensionId = undefined;
				controlHandle = undefined;
				await installAndDiscoverControl(extension.prepare(extensionDir, workDir));
			} : undefined,
			// Pages where Safari does not run extension scripts.
			restrictedUrls: ['https://apps.apple.com/us/app/xcode/id497799835', 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf'],
		},
	});
} catch (error) {
	if (failureStage === 'session') {
		const remote = failures.remote(error);
		const message = remote.message ?? remote.error;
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
		record(failureStage, false, failures.details(error));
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
		['extension', extensionId && (() => driver!.request('DELETE', `/session/${encodeURIComponent(session!.id)}/webextension/${encodeURIComponent(extensionId!)}`, undefined, { timeoutMs: 5_000 }))],
		['session', session && (() => session!.quit())],
		['driver', driver && (() => driver!.close())],
		['fixtures', fixtures && (() => fixtures!.close())],
	] as const) {
		if (!dispose) continue;
		try { await dispose(); }
		catch (error) { record(`${name}-cleanup`, false, failures.details(error)); }
	}
	interruption.close();
	console.log(`safaridriver log: ${join(workDir, 'safaridriver.log')}${options.diagnose ? ' (diagnostics: ~/Library/Logs/com.apple.WebDriver/)' : ''}`);
	finish(interruption.exitCode ?? ownerExitCode);
}
