// @installed-consumer: Preserve native request options and exact bytes through the published service export.
import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as resilience from '@kaiju-ind/capability/resilience';
import * as service from '@kaiju-ind/server/service';

/** Read the values this host accepted; a host may leave some Fetch options unimplemented. */
function requestProperties(request: Request) {
	return {
		url: request.url,
		method: request.method,
		headers: [...request.headers],
		mode: request.mode,
		credentials: request.credentials,
		cache: request.cache,
		integrity: request.integrity,
		redirect: request.redirect,
		referrer: request.referrer,
		referrerPolicy: request.referrerPolicy,
		keepalive: request.keepalive,
	};
}

describe('request options through service input preparation', () => {
	for (const bounded of [false, true]) {
		for (const mode of ['cors', 'same-origin', 'no-cors'] as const) {
			for (const keepalive of [false, true]) {
				it(
					'preserves ' + mode + ' options ' + (keepalive ? 'with' : 'without') + ' keepalive ' +
						(bounded ? 'under a byte limit' : 'with no byte limit'),
					async () => {
						const Empty = response.noContent();
						const Upload = endpoint.post({
							id: 'options-upload',
							path: '/',
							resiliency: bounded ? [resilience.bodyLimit(16)] : [],
							responses: [Empty],
						});
						let observed: ReturnType<typeof requestProperties> & { body: string } | undefined;
						await using runtime = service.create(
							service.compile(
								service.implement(service.define({ id: 'options-input', path: '/', endpoints: [Upload] }), {
									endpoints: [endpoint.handler(Upload, async ({ request }) => {
										observed = { ...requestProperties(request), body: await request.text() };
										return response.create(Empty, undefined);
									})],
								}),
							),
							{ host: {} },
						);
						const incoming = new Request('https://service.invalid/?part=1', {
							method: 'POST',
							body: 'abc',
							mode,
							keepalive,
							credentials: 'include',
							cache: 'no-store',
							integrity: 'sha256-test',
							redirect: 'manual',
							referrer: 'https://service.invalid/form',
							referrerPolicy: 'no-referrer',
						});
						const expected = { ...requestProperties(incoming), body: 'abc' };
						const result = await runtime.fetch(incoming);
						strictEqual(result.status, 204);
						await result.arrayBuffer();
						deepStrictEqual(observed, expected);
					},
				);
			}
		}
	}
});
