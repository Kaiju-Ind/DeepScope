// @installed-consumer: Preserve native response authoring through installed endpoint and service contracts.
import { describe, it } from 'node:test';
import { strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as service from '@kaiju-ind/server/service';

describe('service raw-response declarations', () => {
	it('retains native responses through single-method and method-map service bindings', async () => {
		const Single = endpoint.get({ id: 'raw.single', path: '/single', rawResponse: true });
		const Post = endpoint.operation.post({ id: 'raw.post', rawResponse: true });
		const Path = endpoint.define({ id: 'raw.path', path: '/methods', operations: [Post] });
		const Api = service.define({ id: 'raw.api', path: '/', endpoints: [Single, Path] });
		await using runtime = service.create(
			service.compile(service.implement(Api, {
				endpoints: [
					endpoint.handler(Single, () => new Response('Zoë 🌋', { status: 202, headers: { 'x-owner': 'single' } })),
					endpoint.handler(Path, { post: async () => new Response('posted', { status: 201 }) }),
				],
			})),
			{ host: {} },
		);
		const single = await runtime.fetch(new Request('https://service.invalid/single'));
		strictEqual(single.status, 202);
		strictEqual(single.headers.get('x-owner'), 'single');
		strictEqual(await single.text(), 'Zoë 🌋');
		const methods = await runtime.fetch(new Request('https://service.invalid/methods', { method: 'POST' }));
		strictEqual(methods.status, 201);
		strictEqual(await methods.text(), 'posted');
	});

	it('checks the actual flag when a declaration retains both boolean possibilities', async () => {
		for (const rawResponse of [true, false]) {
			const Read = endpoint.get({
				id: 'raw.configured',
				path: '/configured',
				rawResponse,
				responses: [response.noContent()],
			});
			const Api = service.define({ id: 'raw.configured-api', path: '/', endpoints: [Read] });
			await using runtime = service.create(
				service.compile(service.implement(Api, {
					endpoints: [endpoint.handler(Read, () => new Response(null, { status: 202 }))],
				})),
				{ host: {} },
			);
			const result = await runtime.fetch(new Request('https://service.invalid/configured'));
			strictEqual(result.status, rawResponse ? 202 : 500);
			if (rawResponse) strictEqual(await result.text(), '');
			else strictEqual((await result.json() as { readonly type: string }).type, 'urn:utils:server:undeclared-result');
		}
	});
});
