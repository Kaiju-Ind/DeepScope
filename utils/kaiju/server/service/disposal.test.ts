// @installed-consumer: Concurrent and reentrant service shutdown calls join owned cleanup and share its failure.
import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as resource from '@kaiju-ind/capability/resource';
import * as service from '@kaiju-ind/server/service';

describe('service runtime disposal', () => {
	for (const reject of [false, true]) {
		it('joins concurrent and reentrant cleanup ' + (reject ? 'failure' : 'completion'), async () => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const failure = new Error('owned fixture cleanup failed');
			const Owned = resource.define<AsyncDisposable>()({
				id: 'disposal.resource',
				description: 'A resource whose owner controls cleanup completion.',
			});
			const Empty = response.noContent();
			const Read = endpoint.get({ id: 'disposal.read', path: '/', resources: [Owned], responses: [Empty] });
			let closed = false;
			let reentrantSettled = false;
			let secondSettled = false;
			let reentrant: Promise<unknown> | undefined;
			// Observe both outcomes immediately so a failing fixture never creates an unhandled rejection.
			const outcome = (promise: PromiseLike<void>, settled: () => void) =>
				Promise.resolve(promise).then(
					() => {
						settled();
						return { status: 'fulfilled' };
					},
					(error: unknown) => {
						settled();
						return { status: 'rejected', sameFailure: error === failure };
					},
				);
			const runtime: service.ServiceRuntime = service.create(
				service.compile(service.implement(service.define({ id: 'disposal', path: '/', endpoints: [Read] }), {
					endpoints: [endpoint.handler(Read, async ({ resources }) => {
						await resources.get(Owned);
						return response.create(Empty, undefined);
					})],
					resources: resource.implementations(resource.implement(Owned, {
						create({ ctx }) {
							// Abort listeners run synchronously. Reenter disposal without awaiting its own cleanup.
							ctx.signal.addEventListener('abort', () => {
								reentrant = outcome(runtime[Symbol.asyncDispose](), () => {
									reentrantSettled = true;
								});
							}, { once: true });
							return {
								async [Symbol.asyncDispose]() {
									entered.resolve();
									await release.promise;
									closed = true;
									if (reject) throw failure;
								},
							};
						},
					})),
				})),
				{ host: {} },
			);
			const result = await runtime.fetch(new Request('https://service.invalid/'));
			strictEqual(result.status, 204);
			await result.arrayBuffer();
			const first = outcome(runtime[Symbol.asyncDispose](), () => {});
			await entered.promise;
			const second = outcome(runtime[Symbol.asyncDispose](), () => {
				secondSettled = true;
			});
			try {
				// A fulfilled second call schedules its reaction before this continuation.
				await Promise.resolve();
				strictEqual(closed, false);
				strictEqual(secondSettled, false);
				strictEqual(reentrantSettled, false);
				const unavailable = await runtime.fetch(new Request('https://service.invalid/'));
				strictEqual(unavailable.status, 503);
				await unavailable.arrayBuffer();
			} finally {
				release.resolve();
				await Promise.all([first, second, reentrant]);
			}
			const expected = reject ? { status: 'rejected', sameFailure: true } : { status: 'fulfilled' };
			deepStrictEqual(await first, expected);
			deepStrictEqual(await second, expected);
			deepStrictEqual(await reentrant, expected);
			deepStrictEqual(await outcome(runtime[Symbol.asyncDispose](), () => {}), expected);
			strictEqual(closed, true);
		});
	}
});
