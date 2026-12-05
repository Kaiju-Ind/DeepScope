import { afterEach, expect, it, vi } from 'vitest';
import { probeRegistryWorker, probeStorageLimit } from './diagnostics.mjs';

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it.each(['message', 'error', 'timeout', 'dispatch'] as const)('disposes a registry worker after %s', async (outcome) => {
	vi.useFakeTimers();
	const terminate = vi.fn();
	class ProbeWorker {
		onmessage?: (event: { data: string }) => void;
		onerror?: (event: { message: string }) => void;
		onmessageerror?: () => void;
		terminate = terminate;
		postMessage() {
			if (outcome === 'message') this.onmessage?.({ data: 'loaded' });
			if (outcome === 'error') this.onerror?.({ message: 'failed' });
			if (outcome === 'dispatch') throw new Error('dispatch failed');
		}
	}
	vi.stubGlobal('Worker', ProbeWorker);
	const pending = probeRegistryWorker('safari-web-extension://test/worker.js', 'module');
	await vi.runAllTimersAsync();
	const result = await pending;
	expect(result).toEqual(outcome === 'message' ? 'loaded' : { error: {
		error: 'failed', timeout: 'timeout', dispatch: 'Error: dispatch failed',
	}[outcome] });
	expect(terminate).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
});

it.each(['write', 'read'] as const)('cleans its owned storage keys on a %s failure', async (stage) => {
	const remove = vi.fn();
	const ownKey = 'verify:storage:fixture:0';
	const set = vi.fn(async () => {
		if (stage === 'write') throw new Error('quota');
	});
	const get = vi.fn(async () => { throw new Error('get-all unavailable'); });
	const result = await probeStorageLimit({ set, get, remove }, 'fixture', { chunkSize: 1, maxChunks: 2 });
	expect(set).toHaveBeenCalledWith({ [ownKey]: 'x' });
	expect(remove).toHaveBeenCalledExactlyOnceWith([ownKey]);
	expect(result).toMatchObject({ failure: { stage } });
});

it('preserves both the probe and cleanup failures', async () => {
	const result = await probeStorageLimit({
		set: async () => { throw new Error('quota'); },
		get: async () => ({}),
		remove: async () => { throw new Error('cleanup unavailable'); },
	}, 'fixture', { chunkSize: 1, maxChunks: 1 });
	expect(result).toMatchObject({
		failure: { stage: 'write', error: 'Error: quota' },
		cleanupError: 'Error: cleanup unavailable',
	});
});
