import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as problem from '@kaiju-ind/http/problem';
import * as schema from '@kaiju-ind/schema';
import * as codec from '@kaiju-ind/schema/codec';
import { create } from '@kaiju-ind/server/client';
/** Exact operation inputs remain wire types; successful values use the response codec's application type. */
async function inference(): Promise<void> {
	const numeric = codec.define({
		decode: schema.transform(schema.string(), Number),
		encode: schema.transform(schema.number(), String),
	});
	const Route = endpoint.post({
		id: 'typed',
		path: '/typed',
		json: schema.object({ text: schema.string() }),
		responses: [response.ok(numeric, { description: 'Number.' })],
	});
	const caller = create(Route, {
		baseUrl: 'https://local.invalid',
		fetch: () => Response.json('42'),
		maximumDeclarations: 2,
		maximumRequestBytes: 100,
		maximumResponseBytes: 100,
	});
	const value = await caller.call(Route.operations[0], { json: { text: 'wire' } });
	if (value.kind === 'success') {
		const number: number = value.value;
		void number;
	}
	// @ts-expect-error Authored request shape has a string field.
	caller.call(Route.operations[0], { json: { text: 42 } });
	// @ts-expect-error Required JSON input is not optional.
	caller.call(Route.operations[0], {});
	const Head = endpoint.head({
		id: 'typed.head',
		path: '/typed',
		responses: [response.ok(numeric, { description: 'Bodyless number metadata.' })],
	});
	const head = create(Head, {
		baseUrl: 'https://local.invalid',
		fetch: () => new Response(null),
		maximumDeclarations: 2,
		maximumRequestBytes: 100,
		maximumResponseBytes: 100,
	});
	const result = await head.call(Head.operations[0], {});
	if (result.kind === 'success') {
		const absent: undefined = result.value;
		void absent;
	}
}
void inference;

/** Client problem outcomes retain operation declarations and only the path's actual shared contributions. */
async function problems(): Promise<void> {
	const Missing = problem.define({
		id: 'typed.client.missing',
		type: 'urn:typed:client:missing',
		status: 404,
		title: 'Missing item',
		description: 'The selected item does not exist.',
	});
	const Unauthorized = problem.define({
		id: 'typed.client.unauthorized',
		type: 'urn:typed:client:unauthorized',
		status: 401,
		title: 'Sign in required',
		description: 'The shared path requires an authenticated caller.',
	});
	const Foreign = problem.define({
		id: 'typed.client.conflict',
		type: 'urn:typed:client:conflict',
		status: 409,
		title: 'Conflict',
		description: 'An undeclared problem with a distinct status contract.',
	});
	const options = {
		baseUrl: 'https://service.invalid',
		fetch: () => Response.json({ type: Missing.type, title: Missing.title, status: Missing.status }, { status: 404 }),
		maximumDeclarations: 3,
		maximumRequestBytes: 100,
		maximumResponseBytes: 1024,
	};
	const Single = endpoint.get({ id: 'typed.client.single', path: '/single', problems: [Missing] });
	const single = await create(Single, options).call(Single.operations[0], {});
	type SingleProblem = Extract<typeof single, { readonly kind: 'problem' }>['definition'];
	const declared: SingleProblem = Missing;
	// @ts-expect-error A single-method operation does not gain undeclared problems from its path.
	const undeclared: SingleProblem = Foreign;
	if (single.kind === 'problem') {
		const definition: typeof Missing = single.definition;
		const status: 404 = single.definition.status;
		void [definition, status];
	}

	const Read = endpoint.operation.get({ id: 'typed.client.read', problems: [Missing] });
	const Path = endpoint.define({
		id: 'typed.client.path',
		path: '/shared',
		operations: [Read],
		problems: [Unauthorized],
	});
	const combined = await create(Path, options).call(Read, {});
	type CombinedProblem = Extract<typeof combined, { readonly kind: 'problem' }>['definition'];
	const contributions: readonly [CombinedProblem, CombinedProblem] = [Missing, Unauthorized];
	// @ts-expect-error Combining a path and its operation does not admit a third problem contract.
	const unrelated: CombinedProblem = Foreign;
	if (combined.kind === 'problem') {
		const definition: typeof Missing | typeof Unauthorized = combined.definition;
		const status: 401 | 404 = combined.definition.status;
		void [definition, status];
	}
	void [declared, undeclared, contributions, unrelated];
}
void problems;
