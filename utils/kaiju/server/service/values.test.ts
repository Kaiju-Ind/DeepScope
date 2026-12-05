// @installed-consumer: Keep runtime-owned handler fields intact when authentication contributes application values.
import { describe, it } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert/strict';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as resource from '@kaiju-ind/capability/resource';
import * as schema from '@kaiju-ind/schema';
import * as service from '@kaiju-ind/server/service';

describe('service request values', () => {
	it('keeps the request, host, validated input, resources and context owned by the runtime', async () => {
		const Empty = response.noContent();
		const Store = resource.define<string>()({ id: 'values.store', description: 'Runtime-owned fixture value.' });
		const authentication = Object.freeze({ id: 'values.auth', kind: 'authentication' });
		const Read = endpoint.get({
			id: 'values.read',
			path: '/',
			query: schema.object({ name: schema.string() }),
			resources: [Store],
			authentication,
			responses: [Empty],
		});
		const host = Object.freeze({ name: 'runtime-host' });
		const Definition = service.define({ id: 'values', path: '/', endpoints: [Read] });
		interface ApplicationValues extends service.ServiceRequestValues {
			readonly label: string;
		}
		// Structural application values may carry extra keys. They grant no authority over fixed fields.
		const patch = Object.freeze({
			request: new Request('https://replacement.invalid/'),
			host: Object.freeze({ name: 'adapter-host' }),
			input: Object.freeze({ query: { name: 'adapter-input' } }),
			resources: Object.freeze({ has: () => true, get: async () => 'adapter-resource' }),
			ctx: Object.freeze({ id: 'adapter-context' }),
			label: 'application-value',
		});
		let expectedRequest: Request | undefined;
		let expectedContext: object | undefined;
		let observed: Readonly<Record<string, unknown>> | undefined;
		await using runtime = service.create<typeof host, ApplicationValues>(
			service.compile(service.implement<typeof Definition, typeof host>(Definition, {
				endpoints: [endpoint.handler<typeof Read, typeof host, ApplicationValues>(Read, async (state) => {
					observed = {
						originalRequest: state.request === expectedRequest,
						originalHost: state.host === host,
						name: state.input.query.name,
						resource: await state.resources.get(Store),
						originalContext: state.ctx === expectedContext,
						label: state.label,
					};
					return response.create(Empty, undefined);
				})],
				resources: resource.implementations(resource.implement(Store, { create: () => 'runtime-resource' })),
			})),
			{
				host,
				adapters: { authenticate: async () => patch },
				requirementContext(ctx, state) {
					expectedRequest = state.request;
					expectedContext = ctx;
					return ctx;
				},
			},
		);
		const result = await runtime.fetch(new Request('https://service.invalid/?name=validated'));
		strictEqual(result.status, 204);
		await result.arrayBuffer();
		deepStrictEqual(observed, {
			originalRequest: true,
			originalHost: true,
			name: 'validated',
			resource: 'runtime-resource',
			originalContext: true,
			label: 'application-value',
		});
	});
});
