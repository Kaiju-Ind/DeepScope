import { uniqueStrings, truncate } from "@deepscope/detection/normalizers";
import { SOURCE_LIMITS } from "@deepscope/detection/limits";
import * as dictionary from "@deepscope/detection/observations/dictionary";

const PASSIVE_FETCH_TIMEOUT_MS = 1_500;
const BACKGROUND_FETCH_CONCURRENCY = 4;

/** Collect bounded response-header signals with a credential-free HEAD request; unavailable headers produce an empty record. */
export async function collectResponseHeaders(pageUrl: string, signal?: AbortSignal): Promise<Record<string, string>> {
	try {
		return await withPassiveFetch(pageUrl, {
			cache: 'force-cache',
			credentials: 'omit',
			method: 'HEAD',
		}, (response) => headersToSignalRecord(response.headers), signal);
	} catch {
		return {};
	}
}

/** Fetch unique same-origin candidates in bounded batches, applying both per-source and total text budgets. */
export async function fetchBoundedTextSignals(
	urls: readonly string[],
	allowedOrigin: string,
	maxItems: number,
	maxChars: number,
	maxTotalChars: number,
	signal?: AbortSignal,
): Promise<string[]> {
	signal?.throwIfAborted();
	if (maxItems <= 0 || maxTotalChars <= 0) {
		return [];
	}

	const candidates = uniqueStrings(
		urls.filter((value) => isFetchableSameOriginUrl(value, allowedOrigin)),
	).slice(0, maxItems);

	const fetched: string[] = [];
	const seen = new Set<string>();
	let remainingChars = maxTotalChars;
	for (let index = 0; index < candidates.length; index += BACKGROUND_FETCH_CONCURRENCY) {
		signal?.throwIfAborted();
		const batch = candidates.slice(index, index + BACKGROUND_FETCH_CONCURRENCY);
		const values = await Promise.all(
			batch.map((value) => fetchBoundedText(value, maxChars, signal)),
		);

		// Count distinct body text in candidate order before opening another request window.
		for (const value of values) {
			if (!value || seen.has(value)) continue;
			seen.add(value);
			const bounded = truncate(value, remainingChars);
			if (!bounded) continue;
			fetched.push(bounded);
			remainingChars -= bounded.length;
			if (remainingChars === 0) return fetched;
		}
	}

	return fetched;
}

/** Collect bounded body text; unavailable sources contribute no text. */
async function fetchBoundedText(value: string, maxChars: number, signal?: AbortSignal): Promise<string> {
	try {
		return await withPassiveFetch(value, {
			cache: 'force-cache',
			credentials: 'omit',
		}, (response) => readBoundedText(response, maxChars), signal);
	} catch {
		return '';
	}
}

/** Decode at most the requested text budget and release the body reader. */
async function readBoundedText(response: Response, maxChars: number): Promise<string> {
	if (!response.body) return '';
	if (!response.ok) {
		await response.body.cancel();
		return '';
	}

	const reader = response.body.getReader();
	try {
		const decoder = new globalThis.TextDecoder();
		let text = '';

		while (text.length < maxChars) {
			const { done, value } = await reader.read();
			if (done) break;

			text += decoder.decode(value, { stream: true });
			if (text.length >= maxChars) {
				await reader.cancel();
				break;
			}
		}

		return text.slice(0, maxChars);
	} finally {
		try {
			await reader.cancel();
		} catch {
			// The request may already have aborted or the body may be closed.
		}

		try {
			reader.releaseLock();
		} catch {
			// Some runtimes release the lock as part of canceling the reader.
		}
	}
}

/** Keep the timeout and caller cancellation alive until response consumption finishes. */
async function withPassiveFetch<T>(
	value: string,
	init: RequestInit,
	consume: (response: Response) => T | Promise<T>,
	parentSignal?: AbortSignal,
): Promise<T> {
	parentSignal?.throwIfAborted();
	const controller = new globalThis.AbortController();
	const abortFromParent = () => controller.abort(parentSignal?.reason);
	if (parentSignal) parentSignal.addEventListener('abort', abortFromParent, { once: true });
	const timeoutId = globalThis.setTimeout(
		() => controller.abort(new DOMException('Passive fetch timed out.', 'TimeoutError')),
		PASSIVE_FETCH_TIMEOUT_MS,
	);
	try {
		// Reject redirects before Fetch can contact the next origin or expose its evidence.
		const response = await globalThis.fetch(value, { ...init, redirect: 'error', signal: controller.signal });
		return await consume(response);
	} finally {
		globalThis.clearTimeout(timeoutId);
		if (parentSignal) parentSignal.removeEventListener('abort', abortFromParent);
	}
}

/** Normalize header names and cap their count and value size in a prototype-free signal record. */
function headersToSignalRecord(headers: Headers): Record<string, string> {
	const entries: Array<[string, string]> = [];
	for (const [key, value] of headers.entries()) {
		if (entries.length >= SOURCE_LIMITS.headers) {
			break;
		}

		entries.push([
			key.toLowerCase(),
			truncate(value, SOURCE_LIMITS.headerValueChars),
		]);
	}

	return dictionary.fromEntries(entries);
}

/** Accept only absolute HTTP or HTTPS URLs whose origin exactly matches the collection target. */
function isFetchableSameOriginUrl(value: string, allowedOrigin: string): boolean {
	try {
		const parsed = new globalThis.URL(value);
		return parsed.origin === allowedOrigin && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
	} catch {
		return false;
	}
}
