import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RecordResult } from '../types.ts';
import * as failures from '../errors.ts';

/** Inspect the built manifest and native packager separately from browser acceptance. */
export function inspect(extensionDir: string, workDir: string, recordStatic: RecordResult) {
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
	recordStatic('safari-web-extension-packager', false, { error: String(error instanceof Error && 'stderr' in error ? error.stderr : failures.remote(error).error).slice(0, 600) });
}

}
