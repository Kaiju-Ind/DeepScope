import { expect, it, vi } from 'vitest';
import { findSafariPage, parseSafariBase, safariControlBase } from './control.mjs';

const base = 'safari-web-extension://A2200B';
const probe = { probeId: 'fresh-install' };

it('retains the installation authority and requires an exact options page and probe marker', () => {
	expect(parseSafariBase(base + '/')).toBe(base);
	for (const invalid of [base + '/options.html', base + '?x=1', 'https://A2200B', 'safari-web-extension://name@A2200B']) {
		expect(() => parseSafariBase(invalid)).toThrow('Safari extension base URL');
	}

	expect(safariControlBase(base + '/options.html?verify-probe=fresh-install', probe)).toBe(base);
	expect(safariControlBase(base + '/options.html?verify-probe=old-install', probe)).toBeUndefined();
	expect(safariControlBase(base + '/panel.html?verify-probe=fresh-install', probe)).toBeUndefined();
	expect(safariControlBase(base + '/options.html', { manualBase: base })).toBe(base);
	expect(safariControlBase('safari-web-extension://OTHER/options.html', { manualBase: base })).toBeUndefined();
});

it('adopts the exact early control page and ignores the older and unrelated handles', async () => {
	const pages: Record<string, string> = {
		old: base + '/options.html?verify-probe=fresh-install',
		decoy: base + '/options.html?verify-probe=old-install',
		other: 'https://example.com/',
		control: base + '/options.html?verify-probe=fresh-install',
	};
	let selected = '';
	const session = {
		handles: async () => Object.keys(pages),
		switchTo: async (handle: string) => { selected = handle; },
		url: async () => pages[selected],
	};
	const wake = vi.fn();
	await expect(findSafariPage(session, (url) => safariControlBase(url, probe), {
		exclude: new Set(['old']), attempts: 1, wake,
	})).resolves.toEqual({ handle: 'control', value: base });
	expect(wake).not.toHaveBeenCalled();
});

it('rescans a known blank handle when a matching page finishes loading', async () => {
	let raw = 'about:blank';
	const session = {
		handles: async () => ['control'],
		switchTo: async () => {},
		url: async () => raw,
	};
	await expect(findSafariPage(session, (url) => safariControlBase(url, { manualBase: base }), {
		attempts: 2, interval: 0, wake: async () => { raw = base + '/options.html'; },
	})).resolves.toEqual({ handle: 'control', value: base });
});
