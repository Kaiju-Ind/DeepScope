import { setTimeout as delay } from 'node:timers/promises';
import { WebDriverError } from '../webdriver/protocol.ts';

function safariOrigin(url: URL | null) {
	if (url?.protocol !== 'safari-web-extension:' || !url.host || url.port || url.username || url.password) return undefined;
	// URL.origin is "null" for this scheme. URL.host retains Safari's installation authority.
	return `${url.protocol}//${url.host}`;
}

/** Accept the extension authority supplied by the operator, with an optional trailing slash. */
export function parseSafariBase(input: string) {
	const url = URL.parse(input);
	const base = safariOrigin(url);
	if (!url || !base || !['', '/'].includes(url.pathname) || url.search || url.hash) {
		throw new Error('Safari extension base URL must have the form safari-web-extension://<installation-id>.');
	}
	return base;
}

/**
 * An automatic run requires its own fresh marker; a manual run requires the exact supplied authority.
 * @param {string | undefined} input
 * @param {{ probeId: string } | { manualBase: string }} expected
 */
export function safariControlBase(input: string | undefined, expected: { probeId: string } | { manualBase: string }) {
	const url = URL.parse(input ?? '');
	const base = safariOrigin(url);
	if (!url || !base || url.pathname !== '/options.html') return undefined;
	if ('manualBase' in expected ? base === expected.manualBase : url.searchParams.get('verify-probe') === expected.probeId) return base;
	return undefined;
}

/**
 * Inspect visible WebDriver handles until one identifies the expected page. A blank tab may still be loading.
 * @template T
 * @param {{ handles(): Promise<string[]>, switchTo(handle: string): Promise<unknown>, url(): Promise<string | undefined> }} session
 * @param {(url: string | undefined) => T} identify
 * @param {{ exclude?: Set<string>, attempts?: number, interval?: number, wake?: (attempt: number) => Promise<void>, signal?: AbortSignal }} [options]
 */
export async function findSafariPage<T>(session: { handles(): Promise<string[]>; switchTo(handle: string): Promise<unknown>; url(): Promise<string | undefined> }, identify: (url: string | undefined) => T, {
	exclude = new Set(), attempts = 1, interval = 250, wake = undefined, signal = undefined,
}: { exclude?: Set<string>; attempts?: number; interval?: number; wake?: (attempt: number) => Promise<void>; signal?: AbortSignal } = {}) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		for (const handle of await session.handles()) {
			if (exclude.has(handle)) continue;
			try {
				await session.switchTo(handle);
				const value = identify(await session.url());
				if (value) return { handle, value };
			} catch (error) {
				// A tab may close after handles() reports it. Preserve actual driver or protocol failures.
				if (!(error instanceof WebDriverError && error.webdriver.error === 'no such window')) throw error;
			}
		}
		if (attempt + 1 === attempts) break;
		await wake?.(attempt);
		await delay(interval, undefined, { signal });
	}
	return undefined;
}
