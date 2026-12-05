// @installed-consumer: Release rejected and late response producers through the public service contract.
import { describe, it } from 'node:test';
import { ok, strictEqual } from 'node:assert/strict';
import { ContextDeadlineExceededError } from '@kaiju-ind/context';
import * as resilience from '@kaiju-ind/capability/resilience';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as middleware from '@kaiju-ind/server/middleware';
import * as response from '@kaiju-ind/http/response';
import * as schema from '@kaiju-ind/schema';
import * as service from '@kaiju-ind/server/service';

/** Source cleanup may finish, remain pending, or reject after cancellation starts. */
type Cleanup = 'complete' | 'pending' | 'reject';

/** Own one unread producer and retain cancellation separately from cleanup completion. */
function producer(kind: 'stream' | 'iterator', cleanup: Cleanup) {
	const released = Promise.withResolvers<void>();
	const pending: Promise<void>[] = [];
	const reasons: unknown[] = [];
	let pulls = 0;
	let finished = false;
	/** Record the caller's reason before returning source-owned asynchronous cleanup. */
	const cancel = (reason: unknown): Promise<void> => {
		reasons.push(reason);
		const closing = cleanup === 'reject'
			? Promise.reject(new Error('private fixture cleanup failure'))
			: (cleanup === 'pending' ? released.promise : Promise.resolve()).then(() => {
				finished = true;
			});
		pending.push(closing);
		return closing;
	};
	const iterator: AsyncIterableIterator<string> = {
		[Symbol.asyncIterator]() {
			return this;
		},
		async next() {
			pulls++;
			return { value: 'unused', done: false };
		},
		async return(reason: unknown) {
			await cancel(reason);
			return { value: undefined, done: true };
		},
	};
	const body = kind === 'stream'
		? new ReadableStream<Uint8Array>({
			pull(controller) {
				pulls++;
				controller.enqueue(new TextEncoder().encode('unused'));
			},
			cancel,
		}, { highWaterMark: 0 })
		: iterator;
	return {
		body,
		reasons,
		get pulls() {
			return pulls;
		},
		get finished() {
			return finished;
		},
		/** Let a watchdog or final cleanup retire the fixture's pending cancellation. */
		release: () => released.resolve(),
		/** Settle owned work even when an assertion fails against an unfixed runtime. */
		async close() {
			released.resolve();
			if (body instanceof ReadableStream) {
				if (!body.locked) await body.cancel().catch(() => {});
			} else if (reasons.length === 0) await iterator.return?.().catch(() => {});
			await Promise.allSettled(pending);
		},
	};
}

/** Let all already queued handler and middleware continuations retire before inspecting ownership. */
const nextTurn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('late service results', () => {
	for (const kind of ['raw', 'html-stream', 'html-iterator'] as const) {
		for (const cleanup of ['complete', 'pending', 'reject'] as const) {
			it('releases late ' + kind + ' with ' + cleanup + ' cleanup after caller cancellation', async () => {
				const source = producer(kind === 'html-iterator' ? 'iterator' : 'stream', cleanup);
				const Html = response.html({ id: 'late.html', description: 'A handler-owned HTML producer.' });
				const Read = endpoint.get({ id: 'late.read', path: '/', rawResponse: kind === 'raw', responses: [Html] });
				const entered = Promise.withResolvers<void>();
				const releaseHandler = Promise.withResolvers<void>();
				const returned = Promise.withResolvers<void>();
				const caller = new AbortController();
				const reason = new Error('caller stopped before the handler returned');
				let watchdogExpired = false;
				await using runtime = service.create(
					service.compile(service.implement(
						service.define({ id: 'late', path: '/', endpoints: [Read] }),
						{
							endpoints: [endpoint.handler(Read, async () => {
								entered.resolve();
								await releaseHandler.promise;
								returned.resolve();
								if (kind === 'raw') {
									ok(source.body instanceof ReadableStream);
									return new Response(source.body);
								}
								return response.create(Html, source.body);
							})],
						},
					)),
					{ host: {} },
				);
				const watchdog = setTimeout(() => {
					watchdogExpired = true;
					caller.abort(reason);
					entered.resolve();
					releaseHandler.resolve();
					returned.resolve();
					source.release();
				}, 5_000);
				try {
					// Observe rejection before aborting, while the handler is still independently pending.
					const fetched = Promise.resolve(
						runtime.fetch(new Request('https://service.invalid/', { signal: caller.signal })),
					)
						.then(() => undefined, (error: unknown) => error);
					await entered.promise;
					caller.abort(reason);
					strictEqual(await fetched, reason);
					strictEqual(source.reasons.length, 0);
					releaseHandler.resolve();
					await returned.promise;
					await nextTurn();
					strictEqual(source.reasons.length, 1);
					strictEqual(source.reasons[0], reason);
					strictEqual(source.pulls, 0);
					if (source.body instanceof ReadableStream) strictEqual(source.body.locked, false);
					await runtime[Symbol.asyncDispose]();
					strictEqual(source.reasons.length, 1);
					strictEqual(watchdogExpired, false);
					if (cleanup === 'pending') strictEqual(source.finished, false);
				} finally {
					clearTimeout(watchdog);
					releaseHandler.resolve();
					await returned.promise;
					await source.close();
				}
			});
		}
	}

	it('retains the owned deadline reason when a timed-out handler later returns a response', async () => {
		const source = producer('stream', 'pending');
		const Read = endpoint.get({
			id: 'late.deadline',
			path: '/',
			rawResponse: true,
			resiliency: [resilience.timeout({ seconds: 1 })],
		});
		const releaseHandler = Promise.withResolvers<void>();
		const returned = Promise.withResolvers<void>();
		let signal: AbortSignal | undefined;
		let watchdogExpired = false;
		await using runtime = service.create(
			service.compile(service.implement(
				service.define({ id: 'late.deadline-service', path: '/', endpoints: [Read] }),
				{
					endpoints: [endpoint.handler(Read, async ({ ctx }) => {
						signal = ctx.signal;
						await releaseHandler.promise;
						returned.resolve();
						ok(source.body instanceof ReadableStream);
						return new Response(source.body);
					})],
				},
			)),
			{ host: {} },
		);
		const watchdog = setTimeout(() => {
			watchdogExpired = true;
			releaseHandler.resolve();
			returned.resolve();
			source.release();
		}, 5_000);
		try {
			const result = await runtime.fetch(new Request('https://service.invalid/'));
			strictEqual(result.status, 504);
			await result.arrayBuffer();
			strictEqual(source.reasons.length, 0);
			releaseHandler.resolve();
			await returned.promise;
			await nextTurn();
			strictEqual(source.reasons.length, 1);
			strictEqual(source.reasons[0], signal?.reason);
			ok(source.reasons[0] instanceof ContextDeadlineExceededError);
			strictEqual(source.pulls, 0);
			await runtime[Symbol.asyncDispose]();
			strictEqual(source.finished, false);
			strictEqual(watchdogExpired, false);
		} finally {
			clearTimeout(watchdog);
			releaseHandler.resolve();
			await returned.promise;
			await source.close();
		}
	});
});

describe('rejected service results', () => {
	for (const path of ['raw', 'undeclared', 'invalid'] as const) {
		for (const kind of ['stream', 'iterator'] as const) {
			if (path === 'raw' && kind === 'iterator') continue;
			for (const cleanup of ['complete', 'pending', 'reject'] as const) {
				it('releases ' + path + ' ' + kind + ' results with ' + cleanup + ' cleanup', async () => {
					const source = producer(kind, cleanup);
					const Html = response.html({ id: 'rejected.html', description: 'An undeclared producer.' });
					const Invalid = response.stream(
						schema.define((): response.HtmlBody => schema.reject('private fixture validation failure')),
						{ id: 'rejected.invalid', description: 'A declared stream whose container validation fails.' },
					);
					const Empty = response.noContent();
					const Produce = middleware.define({
						id: 'rejected.produce',
						description: 'Supply a result before the endpoint.',
					});
					const Read = endpoint.get({
						id: 'rejected.read',
						path: '/',
						responses: [Empty, Invalid],
						middleware: [Produce],
					});
					let watchdogExpired = false;
					await using runtime = service.create(
						service.compile(service.implement(
							service.define({ id: 'rejected', path: '/', endpoints: [Read] }),
							{
								endpoints: [endpoint.handler(Read, () => response.create(Empty, undefined))],
								middleware: [middleware.handler(Produce, (): unknown => {
									if (path === 'raw') {
										ok(source.body instanceof ReadableStream);
										return new Response(source.body);
									}
									return path === 'undeclared'
										? response.create(Html, source.body)
										: response.create(Invalid, source.body);
								})],
							},
						)),
						{ host: {} },
					);
					const watchdog = setTimeout(() => {
						watchdogExpired = true;
						source.release();
					}, 5_000);
					try {
						const result = await runtime.fetch(new Request('https://service.invalid/'));
						strictEqual(result.status, 500);
						const text = await result.text();
						strictEqual(JSON.parse(text).type, 'urn:utils:server:undeclared-result');
						strictEqual(text.includes('private'), false);
						strictEqual(source.reasons.length, 1);
						strictEqual(source.pulls, 0);
						if (source.body instanceof ReadableStream) strictEqual(source.body.locked, false);
						await runtime[Symbol.asyncDispose]();
						strictEqual(source.reasons.length, 1);
						strictEqual(watchdogExpired, false);
						if (cleanup === 'pending') strictEqual(source.finished, false);
					} finally {
						clearTimeout(watchdog);
						await source.close();
					}
				});
			}
		}
	}
});
