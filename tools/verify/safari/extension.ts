import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '../webdriver/session.ts';
import { WebDriverError } from '../webdriver/protocol.ts';

// WebDriver returns Safari's composed extension identifier, not the
// per-install UUID that safari-web-extension:// URLs use, and Safari refuses
// WebDriver navigation to those URLs (WebKit bug 252112). The driver installs
// a copy whose background also runs verify-probe-bg.js: once per browser
// session it opens options.html with that install's probe ID. The page is
// the control page, and its URL carries the UUID. Nothing else changes.
/** Prepare a separate diagnostic copy and archive for this installation. */
export function prepare(extensionDir: string, workDir: string) {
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
export async function install(session: Session, { installDir, zip }: ReturnType<typeof prepare>) {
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
			const code = String(error.webdriver.error ?? '');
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
