// @installed-consumer: Discarded response bodies keep their producer cleanup separate from the selected HTTP result.
import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as schema from '@kaiju-ind/schema';
import * as service from '@kaiju-ind/server/service';

/** Give each fixture one response producer and a declared conditional alternative. */
function htmlRuntime(body: response.HtmlBody): service.ServiceRuntime {
	const Html = response.html({ id: 'discard.html', description: 'A response whose producer needs cleanup.' });
	const NotModified = response.notModified({ id: 'discard.not-modified' });
	const Read = endpoint.get({ id: 'discard.read', path: '/', responses: [Html, NotModified] });
	return service.create(
		service.compile(service.implement(
			service.define({ id: 'discard', path: '/', endpoints: [Read] }),
			{ endpoints: [endpoint.handler(Read, () => response.create(Html, body, { headers: { ETag: '"v1"' } }))] },
		)),
		{ host: {} },
	);
}

/** Select one response replacement without consuming the handler's original representation. */
function replacementRequest(status: 304 | 406): Request {
	return new Request('https://service.invalid/', {
		headers: status === 406 ? { Accept: 'application/json' } : { 'If-None-Match': '"v1"' },
	});
}

describe('discarded service response bodies', () => {
	for (const kind of ['stream', 'iterator'] as const) {
		for (const status of [304, 406] as const) {
			for (const cleanup of ['complete', 'pending', 'reject'] as const) {
				it('releases ' + kind + ' on ' + status + ' while cleanup is ' + cleanup, async () => {
					const released = Promise.withResolvers<void>();
					let pulls = 0;
					let cancellations = 0;
					let finished = false;
					let watchdogExpired = false;
					const close = (): Promise<void> => {
						cancellations++;
						if (cleanup === 'reject') return Promise.reject(new Error('private producer cleanup failure'));
						if (cleanup === 'pending') {
							return released.promise.then(() => {
								finished = true;
							});
						}
						finished = true;
						return Promise.resolve();
					};
					const iterator: AsyncIterableIterator<string> = {
						[Symbol.asyncIterator]() {
							return this;
						},
						async next() {
							pulls++;
							return { value: 'unused', done: false };
						},
						async return() {
							await close();
							return { value: undefined, done: true };
						},
					};
					const body = kind === 'stream'
						? new ReadableStream<Uint8Array>({
							pull(controller) {
								pulls++;
								controller.enqueue(new TextEncoder().encode('unused'));
							},
							cancel: close,
						}, { highWaterMark: 0 })
						: iterator;
					await using runtime = htmlRuntime(body);
					// A regression that joins producer cleanup must still release the fixture and report failure.
					const watchdog = setTimeout(() => {
						watchdogExpired = true;
						released.resolve();
					}, 5_000);
					try {
						const result = await runtime.fetch(replacementRequest(status));
						strictEqual(result.status, status);
						const text = await result.text();
						if (status === 304) {
							strictEqual(text, '');
							strictEqual(result.headers.get('etag'), '"v1"');
						} else {
							strictEqual(JSON.parse(text).status, 406);
							strictEqual(result.headers.get('vary'), 'Accept');
							strictEqual(text.includes('private'), false);
						}
						strictEqual(pulls, 0);
						strictEqual(cancellations, 1);
						if (body instanceof ReadableStream) strictEqual(body.locked, false);
						await runtime[Symbol.asyncDispose]();
						strictEqual(cancellations, 1);
						strictEqual(watchdogExpired, false);
						if (cleanup === 'pending') strictEqual(finished, false);
					} finally {
						clearTimeout(watchdog);
						released.resolve();
						if (body instanceof ReadableStream) {
							if (!body.locked) await body.cancel().catch(() => {});
						} else if (cancellations === 0) await iterator.return?.().catch(() => {});
					}
				});
			}
		}
	}

	for (const status of [304, 406] as const) {
		it('leaves an existing stream reader responsible for cleanup on ' + status, async () => {
			let cancellations = 0;
			const source = new ReadableStream<Uint8Array>({
				cancel: () => {
					cancellations++;
				},
			}, { highWaterMark: 0 });
			const reader = source.getReader();
			await using runtime = htmlRuntime(source);
			try {
				const result = await runtime.fetch(replacementRequest(status));
				strictEqual(result.status, status);
				await result.arrayBuffer();
				strictEqual(source.locked, true);
				strictEqual(cancellations, 0);
				await runtime[Symbol.asyncDispose]();
				strictEqual(cancellations, 0);
			} finally {
				await reader.cancel();
				reader.releaseLock();
			}
			strictEqual(cancellations, 1);
			strictEqual(source.locked, false);
		});

		it('releases the actual prepared stream on ' + status, async () => {
			let cancellations = 0;
			const source = new ReadableStream<Uint8Array>({
				cancel: () => {
					cancellations++;
				},
			}, { highWaterMark: 0 });
			const Stream = response.stream(schema.transform(schema.string(), () => source), {
				id: 'discard.prepared',
				description: 'A schema prepares the outgoing stream.',
				contentType: 'text/html',
			});
			const NotModified = response.notModified({ id: 'discard.prepared.not-modified' });
			const Read = endpoint.get({ id: 'discard.prepared.read', path: '/', responses: [Stream, NotModified] });
			await using runtime = service.create(
				service.compile(service.implement(
					service.define({ id: 'discard.prepared.service', path: '/', endpoints: [Read] }),
					{
						endpoints: [
							endpoint.handler(Read, () => response.create(Stream, 'logical input', { headers: { ETag: '"v1"' } })),
						],
					},
				)),
				{ host: {} },
			);
			try {
				const result = await runtime.fetch(replacementRequest(status));
				strictEqual(result.status, status);
				await result.arrayBuffer();
				strictEqual(cancellations, 1);
				strictEqual(source.locked, false);
			} finally {
				if (!source.locked) await source.cancel();
			}
		});
	}

	for (const failure of ['open', 'return'] as const) {
		it('keeps 406 when iterator cleanup throws during ' + failure, async () => {
			let attempts = 0;
			const body: AsyncIterable<string> = {
				[Symbol.asyncIterator]() {
					if (failure === 'open') {
						attempts++;
						throw new Error('private iterator acquisition failure');
					}
					return {
						async next() {
							return { value: 'unused', done: false };
						},
						return() {
							attempts++;
							throw new Error('private iterator return failure');
						},
					};
				},
			};
			await using runtime = htmlRuntime(body);
			const result = await runtime.fetch(replacementRequest(406));
			strictEqual(result.status, 406);
			strictEqual((await result.text()).includes('private'), false);
			strictEqual(attempts, 1);
		});
	}

	for (const kind of ['stream', 'iterator'] as const) {
		it('preserves accepted ' + kind + ' consumption and caller cancellation', async () => {
			const bytes = new TextEncoder();
			const chunks = kind === 'stream' ? [bytes.encode('one'), bytes.encode('two')] : ['one', bytes.encode('two')];
			let returned = 0;
			async function* content() {
				try {
					for (const chunk of chunks) yield chunk;
				} finally {
					returned++;
				}
			}
			const body = kind === 'stream'
				? new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(bytes.encode('one'));
						controller.enqueue(bytes.encode('two'));
						controller.close();
					},
				})
				: content();
			await using runtime = htmlRuntime(body);
			const result = await runtime.fetch(new Request('https://service.invalid/', { headers: { Accept: 'text/html' } }));
			strictEqual(result.status, 200);
			strictEqual(await result.text(), 'onetwo');
			strictEqual(returned, kind === 'iterator' ? 1 : 0);

			const reasons: unknown[] = [];
			const reason = new Error('caller stopped reading');
			let stalled: ReadableStreamDefaultController<Uint8Array> | undefined;
			let watchdogExpired = false;
			const pending: response.HtmlBody = kind === 'stream'
				? new ReadableStream<Uint8Array>({
					start(controller) {
						stalled = controller;
					},
					cancel(value) {
						reasons.push(value);
					},
				})
				: {
					[Symbol.asyncIterator](): AsyncIterator<string> {
						return {
							async next() {
								return { value: 'available', done: false };
							},
							async return(value?: unknown) {
								reasons.push(value);
								return { value: undefined, done: true };
							},
						};
					},
				};
			await using cancellable = htmlRuntime(pending);
			const unread = await cancellable.fetch(new Request('https://service.invalid/'));
			// A native stream's pending read can be cancelled directly. An iterator wrapper must not hide that owner.
			const watchdog = setTimeout(() => {
				watchdogExpired = true;
				stalled?.close();
			}, 5_000);
			try {
				await unread.body!.cancel(reason);
				deepStrictEqual(reasons, [reason]);
				strictEqual(watchdogExpired, false);
			} finally {
				clearTimeout(watchdog);
			}
		});
	}

	it('encodes accepted native text streams through the public HTML contract', async () => {
		const source = new ReadableStream<string>({
			start(controller) {
				controller.enqueue('Zoë ');
				controller.enqueue('🌋');
				controller.close();
			},
		});
		await using runtime = htmlRuntime(source);
		const result = await runtime.fetch(new Request('https://service.invalid/'));
		strictEqual(result.status, 200);
		strictEqual(await result.text(), 'Zoë 🌋');
		strictEqual(source.locked, false);
	});

	for (const reject of [false, true]) {
		it('releases a native reader before accepted-body cleanup ' + (reject ? 'fails' : 'finishes'), async () => {
			const entered = Promise.withResolvers<void>();
			const released = Promise.withResolvers<void>();
			const reason = new Error('caller stopped reading');
			const failure = new Error('producer cleanup failed');
			const reasons: unknown[] = [];
			let controller: ReadableStreamDefaultController<string> | undefined;
			let settled = false;
			let watchdogExpired = false;
			const source = new ReadableStream<string>({
				start(value) {
					controller = value;
				},
				cancel(value) {
					reasons.push(value);
					entered.resolve();
					return released.promise.then(() => {
						if (reject) throw failure;
					});
				},
			}, { highWaterMark: 0 });
			await using runtime = htmlRuntime(source);
			const result = await runtime.fetch(new Request('https://service.invalid/'));
			const cancellation = result.body!.cancel(reason).then(
				() => {
					settled = true;
					return { status: 'fulfilled' };
				},
				(error: unknown) => {
					settled = true;
					return { status: 'rejected', sameFailure: error === failure };
				},
			);
			// Release the deliberately stalled native read if a regression never reaches its cancellation hook.
			const watchdog = setTimeout(() => {
				watchdogExpired = true;
				controller?.close();
				entered.resolve();
				released.resolve();
			}, 5_000);
			try {
				await entered.promise;
				deepStrictEqual(reasons, [reason]);
				strictEqual(source.locked, false);
				strictEqual(settled, false);
				strictEqual(watchdogExpired, false);
			} finally {
				clearTimeout(watchdog);
				released.resolve();
				await cancellation;
			}
			deepStrictEqual(await cancellation, reject ? { status: 'rejected', sameFailure: true } : { status: 'fulfilled' });
		});
	}
});
