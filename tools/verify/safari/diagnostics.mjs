/** This function runs inside the Safari extension page when serialized by the verifier. */
export async function probeRegistryWorker(url, type, timeoutMs = 5000) {
	let worker;
	let timer;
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
export async function probeStorageLimit(storage, runId, { chunkSize = 256 * 1024, maxChunks = 256 } = {}) {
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
