// @installed-consumer: Check failed request setup and borrowed input cleanup through the published service export.
import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as service from '@kaiju-ind/server/service';

describe('request setup input ownership', () => {
	for (const failedOption of ['requestId', 'traceId'] as const) {
		for (const cleanup of ['complete', 'pending', 'reject'] as const) {
			it('cancels unread input when ' + failedOption + ' fails and source cleanup is ' + cleanup, async () => {
				const Empty = response.noContent();
				const Upload = endpoint.post({ id: 'setup-upload', path: '/', responses: [Empty] });
				const Diagnostics = service.observer.define({
					id: 'setup-input-failure',
					description: 'Observe the original setup failure.',
					events: ['failed'],
				});
				const failure = new Error('private request setup fixture');
				const observed: service.ServiceObserverEvent[] = [];
				const released = Promise.withResolvers<void>();
				let calls = 0;
				let cancellations = 0;
				let cleanupFinished = false;
				let watchdogExpired = false;
				const body = new ReadableStream<Uint8Array>({
					cancel() {
						cancellations++;
						if (cleanup === 'reject') throw new Error('private cancellation fixture');
						if (cleanup === 'pending') {
							return released.promise.then(() => {
								cleanupFinished = true;
							});
						}
						cleanupFinished = true;
					},
				});
				await using runtime = service.create(
					service.compile(service.implement(
						service.define({
							id: 'setup-input',
							path: '/',
							endpoints: [Upload],
							observers: [Diagnostics],
						}),
						{
							endpoints: [endpoint.handler(Upload, () => {
								calls++;
								return response.create(Empty, undefined);
							})],
						},
					)),
					{
						host: {},
						requestId() {
							if (failedOption === 'requestId') throw failure;
							return 'request_setup_input';
						},
						traceId() {
							if (failedOption === 'traceId') throw failure;
							return undefined;
						},
						observers: [service.observer.handler(Diagnostics, (event) => {
							observed.push(event);
						})],
					},
				);
				// Release the deliberately pending fixture on a regression so the test can report it.
				// Passing does not wait for this timer or for the caller-owned cleanup promise.
				const watchdog = setTimeout(() => {
					watchdogExpired = true;
					released.resolve();
				}, 5_000);
				try {
					const result = await runtime.fetch(
						new Request('https://service.invalid/', { method: 'POST', body, duplex: 'half' } as RequestInit),
					);
					strictEqual(result.status, 500);
					strictEqual(result.headers.get('x-request-id'), failedOption === 'traceId' ? 'request_setup_input' : null);
					const problem = await result.json();
					strictEqual(problem.type, 'urn:utils:server:internal');
					strictEqual(problem.status, 500);
					strictEqual(JSON.stringify(problem).includes('private'), false);
					strictEqual(calls, 0);
					strictEqual(cancellations, 1);
					strictEqual(body.locked, false);
					deepStrictEqual(observed.map((event) => event.kind), ['failed']);
					deepStrictEqual(observed[0]?.error, { name: 'Error', message: 'private request setup fixture' });
					await runtime[Symbol.asyncDispose]();
					strictEqual(cancellations, 1);
					strictEqual(watchdogExpired, false);
					if (cleanup === 'pending') strictEqual(cleanupFinished, false);
				} finally {
					clearTimeout(watchdog);
					released.resolve();
					// The fixture remains caller-owned if the runtime fails to cancel it.
					if (!body.locked) await body.cancel().catch(() => {});
				}
			});
		}
	}
});
