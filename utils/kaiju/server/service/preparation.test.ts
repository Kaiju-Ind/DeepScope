// @installed-consumer: Preserve cancellation and producer ownership during public asynchronous response validation.
import { describe, it } from 'node:test';
import { deepStrictEqual, ok, strictEqual } from 'node:assert/strict';
import { ContextDeadlineExceededError } from '@kaiju-ind/context';
import * as resilience from '@kaiju-ind/capability/resilience';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as schema from '@kaiju-ind/schema';
import * as service from '@kaiju-ind/server/service';

/** A watchdog reports unfinished work without releasing the independently owned validator. */
const Pending = Symbol('still pending');

/** Observe prompt completion while retaining the original Promise and clearing the test timer. */
async function observe<Value>(promise: PromiseLike<Value>): Promise<Value | typeof Pending> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<typeof Pending>((resolve) => {
				timer = setTimeout(() => resolve(Pending), 250);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Start a public service request while the fixture owns validation completion and rejection. */
function preparation(input: response.HtmlBody = 'authored input', deadline = false) {
	const entered = Promise.withResolvers<void>();
	const validated = Promise.withResolvers<response.HtmlBody>();
	const aborted = Promise.withResolvers<unknown>();
	const completed = Promise.withResolvers<void>();
	const controller = new AbortController();
	const events: service.ServiceObserverEvent[] = [];
	let validations = 0;
	const Contract = schema.defineAsync(async () => {
		validations++;
		entered.resolve();
		return await validated.promise;
	});
	const Ready = response.ok(Contract, {
		id: 'preparation.ready',
		description: 'An asynchronously validated HTML representation.',
		mode: 'html',
	});
	const Read = endpoint.get({
		id: 'preparation.read',
		path: '/',
		...(deadline ? { resiliency: resilience.timeout({ milliseconds: 100 }) } : {}),
		responses: [Ready],
	});
	const Diagnostics = service.observer.define({
		id: 'preparation.events',
		description: 'Observe the actual selected request outcome.',
	});
	const runtime = service.create(
		service.compile(service.implement(
			service.define({ id: 'preparation', path: '/', endpoints: [Read], observers: [Diagnostics] }),
			{
				endpoints: [endpoint.handler(Read, ({ ctx }) => {
					if (ctx.signal.aborted) aborted.resolve(ctx.signal.reason);
					else ctx.signal.addEventListener('abort', () => aborted.resolve(ctx.signal.reason), { once: true });
					return response.create(Ready, input);
				})],
			},
		)),
		{
			host: {},
			observers: [service.observer.handler(Diagnostics, (event) => {
				events.push(event);
				if (event.kind === 'completed') completed.resolve();
			})],
		},
	);
	// Observe both outcomes immediately, including cancellation before an assertion awaits it.
	const result = Promise.resolve(runtime.fetch(new Request('https://test.invalid/', { signal: controller.signal })))
		.then(
			(value) => ({ kind: 'response' as const, value }),
			(error: unknown) => ({ kind: 'rejected' as const, error }),
		);
	return {
		controller,
		entered: entered.promise,
		aborted: aborted.promise,
		completed: completed.promise,
		result,
		events,
		resolve: validated.resolve,
		reject: validated.reject,
		get validations() {
			return validations;
		},
		/** Check service shutdown independently of a discarded producer's pending cleanup. */
		disposeRuntime: () => runtime[Symbol.asyncDispose](),
		/** Release fixture work before joining the request and runtime, including an unfixed implementation. */
		async [Symbol.asyncDispose]() {
			validated.resolve('fixture cleanup');
			controller.abort(new Error('fixture cleanup'));
			const outcome = await result;
			if (outcome.kind === 'response' && !outcome.value.bodyUsed) await outcome.value.body?.cancel().catch(() => {});
			await runtime[Symbol.asyncDispose]();
		},
	};
}

/** Keep producer cleanup independently releasable so a rejected result cannot borrow its latency. */
function producer(kind: 'stream' | 'iterator', cleanup: 'complete' | 'pending' | 'reject' = 'complete') {
	const called = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const pending: Promise<void>[] = [];
	const reasons: unknown[] = [];
	let pulls = 0;
	let closed = false;
	const cancel = (reason: unknown): Promise<void> => {
		closed = true;
		reasons.push(reason);
		called.resolve();
		const completion = cleanup === 'reject'
			? Promise.reject(new Error('producer cleanup failed'))
			: cleanup === 'pending'
			? release.promise
			: Promise.resolve();
		pending.push(completion);
		return completion;
	};
	const iterator: AsyncIterableIterator<string> = {
		[Symbol.asyncIterator]() {
			return this;
		},
		async next() {
			pulls++;
			return closed ? { done: true, value: undefined } : { done: false, value: 'unused' };
		},
		async return(reason: unknown) {
			await cancel(reason);
			return { done: true, value: undefined };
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
		called: called.promise,
		get pulls() {
			return pulls;
		},
		/** Release pending cleanup before another fixture owner joins its stream cancellation. */
		release: () => release.resolve(),
		async close() {
			release.resolve();
			if (body instanceof ReadableStream) {
				if (!body.locked) await body.cancel().catch(() => {});
			} else if (!closed) await iterator.return?.().catch(() => {});
			await Promise.allSettled(pending);
		},
	};
}

describe('asynchronous response preparation', { timeout: 20_000 }, () => {
	for (const reason of [new Error('caller stopped'), new TypeError('caller stopped with a type error')]) {
		it(`retains ${reason.constructor.name} cancellation while validation remains pending`, async () => {
			await using request = preparation();
			await request.entered;
			request.controller.abort(reason);
			const outcome = await observe(request.result);
			ok(outcome !== Pending && outcome.kind === 'rejected');
			strictEqual(outcome.error, reason);
			deepStrictEqual(request.events.map((event) => event.kind), ['started', 'aborted']);
			request.resolve('late success');
			await new Promise((resolve) => setTimeout(resolve, 0));
			deepStrictEqual(request.events.map((event) => event.kind), ['started', 'aborted']);
		});
	}

	it('returns the deadline problem before asynchronous validation finishes', async () => {
		await using request = preparation('input', true);
		await request.entered;
		ok((await request.aborted) instanceof ContextDeadlineExceededError);
		const outcome = await observe(request.result);
		ok(outcome !== Pending && outcome.kind === 'response');
		strictEqual(outcome.value.status, 504);
		strictEqual((await outcome.value.json() as { type: string }).type, 'urn:utils:server:deadline-exceeded');
		await request.completed;
		deepStrictEqual(request.events.map((event) => event.kind), ['started', 'failed', 'response', 'completed']);
		request.resolve('late success');
		await new Promise((resolve) => setTimeout(resolve, 0));
		strictEqual(request.events.filter((event) => event.kind === 'response').length, 1);
	});

	for (const kind of ['stream', 'iterator'] as const) {
		for (const cleanup of ['complete', 'pending', 'reject'] as const) {
			it(`releases original and transformed ${kind} without joining ${cleanup} cleanup`, async () => {
				const input = producer(kind, cleanup);
				const output = producer(kind, cleanup);
				await using request = preparation(input.body);
				const reason = new Error('transformation no longer needed');
				try {
					await request.entered;
					request.controller.abort(reason);
					const outcome = await observe(request.result);
					ok(outcome !== Pending && outcome.kind === 'rejected');
					strictEqual(outcome.error, reason);
					deepStrictEqual(input.reasons, [reason]);
					strictEqual(input.pulls, 0);
					request.resolve(output.body);
					ok(await observe(output.called) !== Pending);
					deepStrictEqual(output.reasons, [reason]);
					strictEqual(output.pulls, 0);
					deepStrictEqual(request.events.map((event) => event.kind), ['started', 'aborted']);
					if (cleanup === 'pending') ok(await observe(request.disposeRuntime()) !== Pending);
				} finally {
					input.release();
					output.release();
					await input.close();
					await output.close();
				}
			});
		}

		it(`does not release the same ${kind} twice after a late transformation`, async () => {
			const source = producer(kind);
			await using request = preparation(source.body);
			const reason = new Error('same producer discarded');
			try {
				await request.entered;
				request.controller.abort(reason);
				const outcome = await observe(request.result);
				ok(outcome !== Pending && outcome.kind === 'rejected');
				request.resolve(source.body);
				await new Promise((resolve) => setTimeout(resolve, 0));
				deepStrictEqual(source.reasons, [reason]);
				strictEqual(source.pulls, 0);
			} finally {
				await source.close();
			}
		});
	}

	it('observes late validation rejection without replacing cancellation or emitting another outcome', async () => {
		const source = producer('iterator');
		await using request = preparation(source.body);
		const reason = new Error('caller stopped validation');
		try {
			await request.entered;
			request.controller.abort(reason);
			const outcome = await observe(request.result);
			ok(outcome !== Pending && outcome.kind === 'rejected');
			strictEqual(outcome.error, reason);
			request.reject(new TypeError('late validation failure'));
			await new Promise((resolve) => setTimeout(resolve, 0));
			deepStrictEqual(source.reasons, [reason]);
			deepStrictEqual(request.events.map((event) => event.kind), ['started', 'aborted']);
		} finally {
			await source.close();
		}
	});

	for (const releaseReader of [false, true]) {
		it(`retains a borrowed reader until it is ${releaseReader ? 'released before handoff' : 'closed by its owner'}`, async () => {
			const source = producer('stream');
			ok(source.body instanceof ReadableStream);
			const reader = source.body.getReader();
			let readerReleased = false;
			await using request = preparation(source.body);
			const reason = new Error('borrowed reader request stopped');
			try {
				await request.entered;
				request.controller.abort(reason);
				const outcome = await observe(request.result);
				ok(outcome !== Pending && outcome.kind === 'rejected');
				strictEqual(source.reasons.length, 0);
				strictEqual(source.body.locked, true);
				if (releaseReader) {
					reader.releaseLock();
					readerReleased = true;
				}
				request.resolve(source.body);
				await new Promise((resolve) => setTimeout(resolve, 0));
				if (releaseReader) deepStrictEqual(source.reasons, [reason]);
				else {
					strictEqual(source.reasons.length, 0);
					strictEqual(source.body.locked, true);
				}
				strictEqual(source.pulls, 0);
			} finally {
				if (!readerReleased) {
					await reader.cancel('reader owner cleanup');
					reader.releaseLock();
				}
				await source.close();
			}
		});
	}

	it('delivers the actual transformed representation after successful validation', async () => {
		await using request = preparation();
		await request.entered;
		request.resolve('checked caf\u00e9');
		const outcome = await request.result;
		ok(outcome.kind === 'response');
		strictEqual(outcome.value.status, 200);
		strictEqual(await outcome.value.text(), 'checked caf\u00e9');
		await request.completed;
		strictEqual(request.validations, 1);
		deepStrictEqual(request.events.map((event) => event.kind), ['started', 'response', 'completed']);
	});

	it('keeps asynchronous validation failure mapped to the existing undeclared-result problem', async () => {
		const source = producer('iterator');
		await using request = preparation(source.body);
		const error = new schema.SchemaValidationError([{ message: 'The authored output is invalid.' }]);
		try {
			await request.entered;
			request.reject(error);
			const outcome = await request.result;
			ok(outcome.kind === 'response');
			strictEqual(outcome.value.status, 500);
			strictEqual((await outcome.value.json() as { type: string }).type, 'urn:utils:server:undeclared-result');
			deepStrictEqual(source.reasons, [error]);
			strictEqual(source.pulls, 0);
		} finally {
			await source.close();
		}
	});
});
