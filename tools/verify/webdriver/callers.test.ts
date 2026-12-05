import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { DriverFixture } from './fixture.ts';

/** The actual CLI is executed; only its native driver and Safari packager are controlled fixtures. */
const verifyDirectory = dirname(dirname(fileURLToPath(import.meta.url)));

/** Run one failing acquisition/report path and observe disposal before test cleanup intervenes. */
async function caller(browser: 'firefox' | 'safari', mode: string, options: { reportDirectory?: boolean; archiveFailure?: boolean; interrupt?: boolean; interruptAt?: 'session' | 'timeouts'; args?: string[]; verbose?: boolean; outerTimeoutMs?: number } = {}) {
	const fixture = await DriverFixture.create(mode);
	let child: ReturnType<typeof spawn> | undefined;
	let closed: Promise<unknown> | undefined;
	/** The outer test only cleans a native group if an assertion exposes an ownership regression. */
	let pid: number | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const extension = join(fixture.directory, 'extension');
		await mkdir(extension);
		await writeFile(join(extension, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'CLI fixture', version: '1.0.0', background: { scripts: [] } }));
		const bin = join(fixture.directory, 'bin');
		await mkdir(bin);
		await writeFile(join(bin, 'xcrun'), '#!/bin/sh\nexit 0\n');
		await chmod(join(bin, 'xcrun'), 0o755);
		if (options.archiveFailure) {
			await writeFile(join(bin, 'zip'), '#!/bin/sh\necho "fixture archive rejected" >&2\nexit 23\n');
			await chmod(join(bin, 'zip'), 0o755);
		}
		const report = options.reportDirectory ? fixture.directory : join(fixture.directory, 'results.json');
		child = spawn(process.execPath, [join(verifyDirectory, `${browser}.mjs`),
			'--extension', extension, '--port', String(fixture.port), '--out', report,
			browser === 'firefox' ? '--geckodriver' : '--driver', fixture.command, ...(options.args ?? [])], {
			env: { ...process.env, TMPDIR: fixture.directory, PATH: `${bin}:${process.env.PATH}`, VERIFY_VERBOSE: options.verbose ? '1' : '' },
			stdio: ['ignore', 'pipe', 'pipe'], detached: true,
		});
		let stdout = '', stderr = '';
		child.stdout!.setEncoding('utf8').on('data', (text: string) => { stdout += text; });
		child.stderr!.setEncoding('utf8').on('data', (text: string) => { stderr += text; });
		closed = once(child, 'close');
		if (options.interrupt) {
			await vi.waitFor(async () => expect(await readFile(join(fixture.directory, 'requests'), 'utf8')).toContain(options.interruptAt === 'timeouts' ? 'POST /session/fixture/timeouts' : 'POST /session'));
			child.kill('SIGTERM');
		}
		await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`CLI fixture did not close: ${stdout}\n${stderr}`)), options.outerTimeoutMs ?? 9_000); })]);
		clearTimeout(timer);
		pid = Number(await readFile(join(fixture.directory, 'pid'), 'utf8'));
		// This assertion precedes the outer test's fallback termination.
		expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
		const requests = await readFile(join(fixture.directory, 'requests'), 'utf8');
		const results = options.reportDirectory ? undefined : JSON.parse(await readFile(report, 'utf8'));
		return { exitCode: child.exitCode, stdout, stderr, requests, results };
	} finally {
		clearTimeout(timer);
		if (pid === undefined) pid = Number(await readFile(join(fixture.directory, 'pid'), 'utf8').catch(() => '')) || undefined;
		for (const ownedPid of [child?.pid, pid]) {
			if (!ownedPid) continue;
			try { process.kill(-ownedPid, 'SIGTERM'); } catch (error) {
				if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
			}
		}
		await delay(25);
		for (const ownedPid of [child?.pid, pid]) {
			if (!ownedPid) continue;
			try { process.kill(-ownedPid, 'SIGKILL'); } catch (error) {
				if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
			}
		}
		await closed;
		await fixture.close();
	}
}

describe.skipIf(process.platform === 'win32')('real verification CLI cleanup', () => {
	it.each(['firefox', 'safari'] as const)('%s stops its native driver after rejected session acquisition', async (browser) => {
		const result = await caller(browser, 'session-failure');
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('fixture session rejected');
		expect(result.requests).not.toContain('DELETE /session/fixture');
	});

	it.each(['firefox', 'safari'] as const)('%s deletes an acquired session after timeout setup rejects', async (browser) => {
		const result = await caller(browser, 'timeout-failure');
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('fixture timeouts rejected');
		expect(result.requests).toContain('DELETE /session/fixture');
	});

	it.each(['firefox', 'safari'] as const)('%s completes native cleanup before a report write fails', async (browser) => {
		const result = await caller(browser, 'scenario-failure', { reportDirectory: true });
		expect(result.exitCode).toBe(1);
		expect(result.stderr).toContain('EISDIR');
		expect(result.requests).toContain('DELETE /session/fixture');
	});

	it('preserves Safari owner-action exit status after joined cleanup', async () => {
		const result = await caller('safari', 'automation-off');
		expect(result.exitCode).toBe(2);
		expect(result.results).toContainEqual(expect.objectContaining({ scenario: 'session', pass: false, ownerAction: expect.stringContaining('Allow remote automation') }));
	});

	it.each(['copy', 'archive'])('closes Safari resources when diagnostic %s preparation fails', async (step) => {
		const result = await caller('safari', step === 'copy' ? 'copy-failure' : 'normal', { archiveFailure: step === 'archive' });
		expect(result.exitCode).toBe(1);
		expect(result.requests).toContain('DELETE /session/fixture');
		expect(result.stdout).toContain(step === 'copy' ? 'ENOENT' : 'fixture archive rejected');
	});

	it('preserves both the scenario and unexpected session-cleanup failure', async () => {
		const result = await caller('firefox', 'scenario-quit-error');
		expect(result.results).toEqual(expect.arrayContaining([
			expect.objectContaining({ scenario: 'driver', pass: false, error: expect.stringContaining('fixture scenario rejected') }),
			expect.objectContaining({ scenario: 'session-cleanup', pass: false, error: expect.stringContaining('fixture quit rejected') }),
		]));
	});

	it('stops Firefox after the ten-second DELETE deadline if the response body stalls', async () => {
		const result = await caller('firefox', 'scenario-quit-stall', { outerTimeoutMs: 14_000 });
		expect(result.exitCode).toBe(1);
		expect(result.results).toContainEqual(expect.objectContaining({ scenario: 'session-cleanup', pass: false, error: expect.stringContaining('within 10000ms') }));
		expect(result.requests).toMatch(/DELETE \/session\/fixture[\s\S]*SIGNAL SIGTERM/);
	}, 16_000);

	it.each(['firefox', 'safari'] as const)('%s cancels a partial session and joins cleanup on SIGTERM', async (browser) => {
		const result = await caller(browser, 'session-stall', { interrupt: true });
		expect(result.exitCode).toBe(143);
		expect(result.stdout).toContain('Verification interrupted by SIGTERM');
	});

	it.each(['firefox', 'safari'] as const)('%s attempts known-session DELETE before stopping its driver after interruption', async (browser) => {
		const result = await caller(browser, 'timeout-stall', { interrupt: true, interruptAt: 'timeouts' });
		expect(result.exitCode).toBe(143);
		expect(result.requests).toContain('DELETE /session/fixture');
		expect(result.requests.indexOf('DELETE /session/fixture')).toBeLessThan(result.requests.indexOf('SIGNAL SIGTERM'));
		expect(result.results).not.toContainEqual(expect.objectContaining({ scenario: 'session-cleanup' }));
	});
});

describe.skipIf(process.platform === 'win32')('Safari control page in the verification CLI', () => {
	it('uses the probe that opens during install and releases the installation it owns', async () => {
		const result = await caller('safari', 'safari-control-early', { args: ['--only', ''] });
		expect(result.exitCode).toBe(0);
		expect(result.results).toContainEqual(expect.objectContaining({ scenario: 'webdriver-install-extension', pass: true }));
		expect(result.results).toContainEqual(expect.objectContaining({ scenario: 'safari-worker-fetch', pass: true }));
		expect(result.requests).toContain('POST /session/fixture/webextension');
		expect(result.requests).toContain('DELETE /session/fixture/webextension/fixture-extension');
		expect(result.requests.match(/SCRIPT TIMEOUT \d+/g)).toEqual(['SCRIPT TIMEOUT 180000', 'SCRIPT TIMEOUT 12000', 'SCRIPT TIMEOUT 180000']);
		expect(result.requests).toContain('FIXTURE URL QUERIES ["http://127.0.0.1/wp.html"]');
		expect(result.requests).toContain('FIXTURE TAB RECEIPT {"wpTab":{"id":0,"windowId":1}}');
	});

	it.each([
		['wp', '', '["http://127.0.0.1/wp.html"]', '{}'],
		['spa', 'preinstall', '["http://127.0.0.1/wp.html","http://127.0.0.1/spa.html"]', '{"wpTab":{"id":0,"windowId":1}}'],
	])('reports a missing required %s fixture without adopting a similar tab', async (page, only, patterns, receipt) => {
		const result = await caller('safari', `safari-discovery-missing-${page}`, { args: ['--only', only] });
		expect(result.exitCode).toBe(1);
		expect(result.results).toContainEqual(expect.objectContaining({
			scenario: 'fixture-discovery', pass: false, error: expect.stringContaining('required local fixture tabs'),
		}));
		expect(result.requests).toContain(`FIXTURE URL QUERIES ${patterns}`);
		expect(result.requests).toContain(`FIXTURE TAB RECEIPT ${receipt}`);
		expect(result.requests).toContain('DELETE /session/fixture/webextension/fixture-extension');
		expect(result.requests).toContain('DELETE /session/fixture\n');
	});

	it('uses the remote fixture deadline and skips scenarios and journal reads before ordered cleanup', async () => {
		const result = await caller('safari', 'safari-discovery-timeout', { args: ['--only', 'panel-page'], verbose: true });
		expect(result.exitCode).toBe(1);
		expect(result.results).toContainEqual(expect.objectContaining({
			scenario: 'fixture-discovery', pass: false, error: expect.stringContaining('fixture tab query reached the remote deadline'),
		}));
		expect(result.results).not.toContainEqual(expect.objectContaining({ scenario: 'full-page-panel' }));
		expect(result.requests.match(/POST \/session\/fixture\/execute\/async/g)).toHaveLength(3);
		const afterQuery = result.requests.split('FIXTURE TAB QUERY 12000\n')[1];
		expect(afterQuery?.split('\n').filter(Boolean)).toEqual([
			'DELETE /session/fixture/webextension/fixture-extension',
			'DELETE /session/fixture',
			'SIGNAL SIGTERM',
		]);
	});

	it('ends the session instead of retrying an install with an unknown outcome', async () => {
		const result = await caller('safari', 'safari-install-ambiguous', { args: ['--only', ''] });
		expect(result.exitCode).toBe(1);
		expect(result.stdout).toContain('fixture install receipt lost');
		expect(result.requests.match(/POST \/session\/fixture\/webextension/g)).toHaveLength(1);
		expect(result.requests).toContain('DELETE /session/fixture');
	});

	it.each(['visible', 'missing'] as const)('keeps an external installation untouched when its control page is %s', async (page) => {
		const result = await caller('safari', `safari-manual-${page}`, {
			args: ['--only', '', '--base-url', 'safari-web-extension://FIXTURE'],
			archiveFailure: true,
		});
		expect(result.exitCode).toBe(page === 'visible' ? 0 : 1);
		expect(result.requests).not.toContain('/webextension');
		expect(result.stdout).not.toContain('fixture archive rejected');
		if (page === 'visible') {
			expect(result.results).toContainEqual(expect.objectContaining({ scenario: 'webdriver-control-page', pass: true }));
		} else {
			expect(result.stdout).toContain('Safari keeps normal browsing windows separate from automation');
		}
	});
});
