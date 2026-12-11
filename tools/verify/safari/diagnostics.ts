import { randomUUID } from 'node:crypto';
import type { Extension, RecordResult } from '../types.ts';

/** This function runs inside the Safari extension page when serialized by the verifier. */
export async function probeRegistryWorker(url: string, type: WorkerType, timeoutMs = 5000) {
	let worker: Worker | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		worker = new Worker(url, { type });
		const ownedWorker = worker;
		return await new Promise((resolve) => {
			timer = setTimeout(() => resolve({ error: 'timeout' }), timeoutMs);
			ownedWorker.onmessage = (event) => resolve(event.data);
			ownedWorker.onerror = (event) => resolve({ error: event.message || 'worker error' });
			ownedWorker.onmessageerror = () => resolve({ error: 'worker response could not be decoded' });
			ownedWorker.postMessage('go');
		});
	} catch (error) {
		return { error: String(error) };
	} finally {
		clearTimeout(timer);
		worker?.terminate();
	}
}

/** Test storage enumeration only on the disposable installation. Try cleanup even after a rejected write. */
export async function probeStorageLimit(storage: { set(values: Record<string, string>): Promise<unknown>; get(keys: null): Promise<unknown>; remove(keys: string[]): Promise<unknown>; getKeys?: unknown }, runId: string, { chunkSize = 256 * 1024, maxChunks = 256 } = {}) {
	const chunk = 'x'.repeat(chunkSize);
	const keys = [];
	let failure;
	let cleanupError;
	try {
		for (let index = 0; index < maxChunks; index++) {
			const key = `verify:storage:${runId}:${index}`;
			// Keep attempted keys too, because a write may have taken effect before its reply failed.
			keys.push(key);
			let stage = 'write';
			try {
				await storage.set({ [key]: chunk });
				stage = 'read';
				await storage.get(null);
			} catch (error) {
				failure = { stage, error: String(error), failedAtMiB: ((index + 1) * chunkSize) / (1024 * 1024) };
				break;
			}
		}
	} finally {
		if (keys.length) {
			try { await storage.remove(keys); }
			catch (error) { cleanupError = String(error); }
		}
	}
	return {
		failedAtMiB: failure?.failedAtMiB ?? null,
		...(failure ? { failure, error: failure.error } : { note: `no failure up to ${(maxChunks * chunkSize) / (1024 * 1024)} MiB` }),
		...(cleanupError ? { cleanupError } : {}),
		getKeys: typeof storage.getKeys,
	};
}

/** Record host access and bounded worker/storage probes after the control page is ready. */
export async function inspect(ext: Extension, record: RecordResult, { automatic, storageLimit }: { automatic: boolean; storageLimit: boolean }) {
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
	if (automatic) {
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
	if (storageLimit) {
		// Bound the storage.local enumeration probe and remove only this run's keys.
		const limit = await ext(`async (runId) => {
			const probe = ${probeStorageLimit};
			return probe(browser.storage.local, runId);
		}`, randomUUID());
		record('storage-get-all-limit', !limit.cleanupError, { note: 'informational except cleanup failures', ...limit });
	}

}
