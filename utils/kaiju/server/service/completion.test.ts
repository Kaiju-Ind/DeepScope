import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as service from '@kaiju-ind/server/service';
import * as resource from '@kaiju-ind/capability/resource';

describe('service response cancellation observation', () => {
	for (const cleanupOutcome of ['completed', 'failed'] as const) {
		it(`reports an aborted response when its source cleanup ${cleanupOutcome}`, { timeout: 10_000 }, async () => {
			const entered = Promise.withResolvers<void>();
			const cleanup = Promise.withResolvers<void>();
			const terminal = Promise.withResolvers<service.ServiceObserverEvent>();
			const reason = new Error('The caller stopped reading.');
			const failure = new Error('Source cleanup failed.');
			const events: service.ServiceObserverEvent[] = [];
			let cancellations = 0;
			let sourceReason: unknown;
			const source = new ReadableStream<Uint8Array>({
				pull() {
					entered.resolve();
				},
				cancel(value) {
					cancellations++;
					sourceReason = value;
					return cleanup.promise;
				},
			}, { highWaterMark: 0 });
			const Read = endpoint.get({ id: 'pending-response', path: '/pending', rawResponse: true });
			const Diagnostics = service.observer.define({
				id: 'response-delivery',
				description: 'Observe the delivered response outcome.',
			});
			const definition = service.define({
				id: 'pending-response',
				path: '/',
				endpoints: [Read],
				observers: [Diagnostics],
			});
			await using runtime = service.create(
				service.compile(service.implement(definition, {
					endpoints: [endpoint.handler(Read, () => new Response(source))],
					resources: resource.implementations(),
				})),
				{
					host: {},
					observers: [service.observer.handler(Diagnostics, (event) => {
						events.push(event);
						if (event.kind === 'completed' || event.kind === 'aborted' || event.kind === 'failed') {
							terminal.resolve(event);
						}
					})],
				},
			);
			const response = await runtime.fetch(new Request('https://service.invalid/pending'));
			const reader = response.body!.getReader();
			const pendingRead = reader.read();
			await entered.promise;
			const cancellation = reader.cancel(reason).then(
				() => undefined,
				(error: unknown) => error,
			);
			try {
				deepStrictEqual(await pendingRead, { done: true, value: undefined });
				if (cleanupOutcome === 'failed') cleanup.reject(failure);
				else cleanup.resolve();
				strictEqual(await cancellation, cleanupOutcome === 'failed' ? failure : undefined);
				const event = await terminal.promise;
				deepStrictEqual(events.map((value) => value.kind), ['started', 'response', 'aborted']);
				deepStrictEqual(event.completion, { outcome: 'cancelled', bytes: 0 });
				deepStrictEqual(event.error, { name: 'Error', message: reason.message });
				strictEqual(cancellations, 1);
				strictEqual(sourceReason, reason);
				strictEqual(source.locked, false);
			} finally {
				cleanup.resolve();
				await cancellation;
				reader.releaseLock();
			}
		});
	}
});
