import * as endpoint from '@kaiju-ind/server/endpoint';
import * as response from '@kaiju-ind/http/response';
import * as schema from '@kaiju-ind/schema';
import * as resource from '@kaiju-ind/capability/resource';
import * as service from '@kaiju-ind/server/service';

/** Application fields preserve inference without narrowing or replacing fixed handler fields. */
function values(): void {
	const Empty = response.noContent();
	const Read = endpoint.get({
		id: 'typed.values',
		path: '/',
		query: schema.object({ name: schema.string() }),
		responses: [Empty],
	});
	interface ApplicationValues extends endpoint.EndpointRequestValues {
		readonly request: number;
		readonly host: number;
		readonly input: number;
		readonly resources: number;
		readonly ctx: number;
		readonly label: string;
	}
	endpoint.handler<typeof Read, { readonly name: string }, ApplicationValues>(Read, (state) => {
		const label: string = state.label;
		const name: string = state.input.query.name;
		const host: string = state.host.name;
		const request: Request = state.request;
		// @ts-expect-error An application field cannot turn the native Request into a number.
		const requestNumber: number = state.request;
		// @ts-expect-error The application extension cannot replace the declared host type.
		const hostNumber: number = state.host;
		// @ts-expect-error Validated input remains the operation's inferred schema result.
		const inputNumber: number = state.input;
		// @ts-expect-error Resources remain the operation's declared resolver.
		const resourcesNumber: number = state.resources;
		// @ts-expect-error The execution context retains its framework-owned type.
		const contextNumber: number = state.ctx;
		void [label, name, host, request, requestNumber, hostNumber, inputNumber, resourcesNumber, contextNumber];
		return response.create(Empty, undefined);
	});
}
void values;

/** Raw response inference survives authoring, exact binding and heterogeneous service composition. */
function rawResponses(
	optional: { readonly rawResponse?: true },
	optionalFalse: { readonly rawResponse?: false },
): void {
	const Empty = response.noContent();
	const Raw = endpoint.get({ id: 'typed.raw', path: '/raw', rawResponse: true });
	const enabled: true = Raw.operations[0].rawResponse;
	const binding = endpoint.handler(Raw, () => new Response('raw'));
	const asynchronous = endpoint.handler(Raw, async () => new Response('raw'));
	const erased: endpoint.AnyEndpointHandlerBinding = binding;
	const Api = service.define({ id: 'typed.raw-api', path: '/', endpoints: [Raw] });
	service.implement(Api, { endpoints: [binding] });
	endpoint.handlers(asynchronous);

	const Read = endpoint.operation.get({ id: 'typed.raw-read', rawResponse: true });
	const Write = endpoint.operation.post({ id: 'typed.declared-write', responses: [Empty] });
	const Path = endpoint.define({ id: 'typed.raw-path', path: '/methods', operations: [Read, Write] });
	endpoint.handler(Path, Read, () => new Response('read'));
	const map = endpoint.handler(Path, {
		get: () => new Response('read'),
		post: () => response.create(Empty, undefined),
	});
	endpoint.handlers(map);
	const Methods = service.define({ id: 'typed.raw-methods', path: '/', endpoints: [Path] });
	service.implement(Methods, { endpoints: [map] });

	const Default = endpoint.get({ id: 'typed.raw-default', path: '/default', responses: [Empty] });
	const False = endpoint.get({ id: 'typed.raw-false', path: '/false', rawResponse: false, responses: [Empty] });
	const Absent = endpoint.get({
		id: 'typed.raw-undefined',
		path: '/undefined',
		rawResponse: undefined,
		responses: [Empty],
	});
	const defaults: readonly [false, false, false] = [
		Default.operations[0].rawResponse,
		False.operations[0].rawResponse,
		Absent.operations[0].rawResponse,
	];
	// @ts-expect-error A native Response needs a possibly enabled raw-response contract.
	endpoint.handler(Default, () => new Response());
	// @ts-expect-error An explicit false flag permits only declared response or problem results.
	endpoint.handler(False, async () => new Response());
	// @ts-expect-error The declared-only method in a mixed path does not inherit another method's flag.
	endpoint.handler(Path, Write, () => new Response());

	const Optional = endpoint.get({ id: 'typed.raw-optional', path: '/optional', responses: [Empty], ...optional });
	type OptionalFlag = typeof Optional.operations[0]['rawResponse'];
	const possible: readonly [OptionalFlag, OptionalFlag] = [true, false];
	endpoint.handler(Optional, () => new Response());
	const Disabled = endpoint.get({
		id: 'typed.raw-optional-false',
		path: '/optional-false',
		responses: [Empty],
		...optionalFalse,
	});
	const disabled: false = Disabled.operations[0].rawResponse;
	void [enabled, erased, defaults, possible, disabled];
}
void rawResponses;

/** Configuration alternatives retain every flag value that the selected operation can produce. */
function rawResponseAlternatives(
	input:
		| { readonly id: 'typed.union'; readonly path: '/union'; readonly rawResponse: true }
		| {
			readonly id: 'typed.union';
			readonly path: '/union';
			readonly responses: readonly [ReturnType<typeof response.noContent>];
		},
): void {
	const Selected = endpoint.get(input);
	type Flag = typeof Selected.operations[0]['rawResponse'];
	const possible: readonly [Flag, Flag] = [true, false];
	endpoint.handler(Selected, () => new Response());
	void possible;
}
void rawResponseAlternatives;

/** Resolver types retain declared value contracts while the runtime enforces exact definition identity. */
function declaredResources(): void {
	const Text = resource.define<string>()({ id: 'typed.resource.text', description: 'Declared text.' });
	const Count = resource.define<number>()({ id: 'typed.resource.count', description: 'Path-owned counter.' });
	const Foreign = resource.define<boolean>()({ id: 'typed.resource.foreign', description: 'Unrelated flag.' });
	const Empty = response.noContent();
	const Read = endpoint.get({ id: 'typed.resource.read', path: '/read', resources: [Text], responses: [Empty] });
	endpoint.handler(Read, async ({ resources }) => {
		const text: string = await resources.get(Text);
		const present: boolean = resources.has(Text);
		// @ts-expect-error The single-method operation does not declare a numeric resource.
		resources.has(Count);
		// @ts-expect-error An unrelated value contract cannot be acquired through this operation.
		await resources.get(Count);
		void [text, present];
		return response.create(Empty, undefined);
	});
	const NoResources = endpoint.get({ id: 'typed.resource.none', path: '/none', responses: [Empty] });
	endpoint.handler(NoResources, async ({ resources }) => {
		// @ts-expect-error An empty declaration grants no resource lookup capability.
		resources.has(Text);
		// @ts-expect-error An empty declaration grants no resource acquisition capability.
		await resources.get(Text);
		return response.create(Empty, undefined);
	});

	const Operation = endpoint.operation.get({ id: 'typed.resource.operation', resources: [Text], responses: [Empty] });
	const Path = endpoint.define({
		id: 'typed.resource.path',
		path: '/path',
		resources: [Count],
		operations: [Operation],
	});
	endpoint.handler(Path, Operation, async ({ resources }) => {
		const text: string = await resources.get(Text);
		const count: number = await resources.get(Count);
		// @ts-expect-error Combined path and operation scopes do not admit a third value contract.
		await resources.get(Foreign);
		void [text, count];
		return response.create(Empty, undefined);
	});
	endpoint.handler(Path, {
		get: async ({ resources }) => {
			const text: string = await resources.get(Text);
			const count: number = await resources.get(Count);
			// @ts-expect-error Method-map authoring retains the same exact effective resource scope.
			resources.has(Foreign);
			void [text, count];
			return response.create(Empty, undefined);
		},
	});
}
void declaredResources;
