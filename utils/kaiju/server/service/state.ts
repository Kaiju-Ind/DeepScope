/**
 * Keep request values, middleware context and exact resource authority together.
 * Resolvers borrow the resource collection; definitions select the allowed resources.
 * @module
 */
import * as catalog from '@kaiju-ind/collection/catalog';
import type * as endpoint from '@kaiju-ind/server/endpoint';
import type {
	MiddlewareContextDefinition,
	MiddlewareContextValue,
	MiddlewareDefinition,
	MiddlewareResourceResolver,
} from '@kaiju-ind/server/middleware';
import type { ResourceCollection, ResourceDefinition } from '@kaiju-ind/capability/resource';
import type {
	EffectiveServiceOperation,
	ServiceContextStore,
	ServiceExecutionContext,
	ServiceInputValues,
	ServiceRequestState,
	ServiceRequestStatePatch,
	ServiceRequestValues,
} from './types.ts';
import { ServiceRuntimeConfigurationError } from './configuration.ts';

/** Definition-only envelopes belong to one runtime; request authority is never cached here. @internal */
export interface ResourceEnvelopesType {
	readonly operations: WeakMap<EffectiveServiceOperation, ReadonlySet<ResourceDefinition>>;
	readonly middleware: WeakMap<MiddlewareDefinition, ReadonlySet<ResourceDefinition>>;
}

/**
 * Snapshot the compiled resource graph once before acquiring service ownership.
 *
 * Exact object identity selects each envelope. Compilation fixes these declarations;
 * neither a string ID nor Object.freeze() on arbitrary caller input proves identity
 * or authority. Keeping the maps local to create() also prevents one runtime from
 * retaining another runtime's graph. Resolvers still borrow the current request ctx.
 *
 * @internal
 */
export function prepareResourceEnvelopes(operations: readonly EffectiveServiceOperation[]): ResourceEnvelopesType {
	const result: ResourceEnvelopesType = { operations: new WeakMap(), middleware: new WeakMap() };
	for (const operation of operations) {
		result.operations.set(operation, new Set(operation.resources));
		for (const definitions of Object.values(operation.middleware)) {
			for (const definition of definitions) {
				if (!result.middleware.has(definition)) {
					result.middleware.set(definition, new Set(resourceClosure(definition.resources)));
				}
			}
		}
	}
	return result;
}

/**
 * Keep request-local middleware values under exact definition-object keys.
 *
 * Each request gets a fresh map. Equal IDs on independently authored definitions
 * do not share a value; a read before its producer runs fails explicitly.
 *
 * @internal
 */
export function createContextStore(): ServiceContextStore {
	const values = new Map<MiddlewareContextDefinition, unknown>();
	return Object.freeze({
		/**
		 * Test whether this exact middleware context definition has a value in this request.
		 *
		 * @internal
		 */
		has<Definition extends MiddlewareContextDefinition>(definition: Definition): boolean {
			return values.has(definition);
		},
		/**
		 * Read a value only after its producer ran; an equal ID on another definition cannot supply it.
		 *
		 * @internal
		 */
		get<Definition extends MiddlewareContextDefinition>(definition: Definition): MiddlewareContextValue<Definition> {
			if (!values.has(definition)) {
				throw new TypeError(`Middleware context ${JSON.stringify(definition.id)} is unavailable.`);
			}
			return values.get(definition) as MiddlewareContextValue<Definition>;
		},
		/**
		 * Publish the value under its exact middleware context definition for later stages of this request.
		 *
		 * @internal
		 */
		set<Definition extends MiddlewareContextDefinition>(
			definition: Definition,
			value: MiddlewareContextValue<Definition>,
		): void {
			values.set(definition, value);
		},
	});
}

/**
 * Require a concrete dependency-bearing resource definition before checking request acquisition authority.
 *
 * @internal
 */
function requireConcreteResource(
	definition: endpoint.EndpointResourceDefinition,
): ResourceDefinition {
	if (!isConcreteResource(definition)) {
		throw new ServiceRuntimeConfigurationError(
			`Resource reference ${JSON.stringify(definition.id)} is not a concrete @kaiju-ind/resource definition.`,
		);
	}
	return definition;
}

/**
 * Recognize a concrete Resource declaration; a catalog ID without dependency metadata cannot be resolved here.
 *
 * @internal
 */
function isConcreteResource(
	definition: endpoint.EndpointResourceDefinition,
): definition is ResourceDefinition {
	return definition.kind === 'resource' &&
		'dependencies' in definition &&
		typeof (definition as { readonly dependencies?: unknown }).dependencies === 'object' &&
		(definition as { readonly dependencies?: unknown }).dependencies !== null;
}

/**
 * Restrict resource access to the effective operation envelope.
 *
 * The collection owns lazy acquisition and cleanup. This request-local view
 * borrows that collection but rejects definitions outside the compiled allow set
 * before it can acquire a provider.
 *
 * @internal
 */
export function createResourceResolver(
	collection: ResourceCollection,
	allowed: ReadonlySet<ResourceDefinition>,
	ctx: ServiceExecutionContext,
): endpoint.EndpointResourceResolver & MiddlewareResourceResolver {
	return Object.freeze({
		/**
		 * Test declared resource coverage inside this request envelope without acquiring the provider.
		 *
		 * @internal
		 */
		has<Definition extends endpoint.EndpointResourceDefinition>(definition: Definition): boolean {
			return isConcreteResource(definition) && allowed.has(definition) && collection.has(definition);
		},
		/**
		 * Reject out-of-envelope definitions before asking the collection to acquire under this request context.
		 *
		 * @internal
		 */
		async get<Definition extends endpoint.EndpointResourceDefinition>(
			definition: Definition,
		): Promise<endpoint.EndpointResourceValue<Definition>> {
			const concrete = requireConcreteResource(definition);
			if (!allowed.has(concrete)) {
				throw new TypeError(`Resource ${JSON.stringify(concrete.id)} is outside the effective operation envelope.`);
			}
			return await collection.get(ctx, concrete) as endpoint.EndpointResourceValue<Definition>;
		},
	});
}

/**
 * Build the compiled middleware's dependency envelope once using exact definitions, dependencies first.
 * Compilation has already rejected resource cycles and conflicting identity.
 *
 * @internal
 */
function resourceClosure(input: MiddlewareDefinition['resources']): ResourceDefinition[] {
	if (input === undefined) return [];
	const roots = catalog.values(input).map(requireConcreteResource);
	const result: ResourceDefinition[] = [];
	const seen = new Set<ResourceDefinition>();
	const visit = (definition: ResourceDefinition): void => {
		if (seen.has(definition)) return;
		seen.add(definition);
		for (const dependency of Object.values(definition.dependencies)) visit(dependency);
		result.push(definition);
	};
	for (const root of roots) visit(root);
	return result;
}

/**
 * Expose a shallow request-state view and an operation-limited resource resolver.
 * Borrowed Request, host, values, and context keep their owners; Object.freeze does not freeze those resources.
 *
 * @internal
 */
export function freezeState<Host extends object, Values extends ServiceRequestValues>(
	state: MutableServiceRequestState<Host, Values>,
): ServiceRequestState<Host, Values> {
	const { requestValues, resources, resourceEnvelopes, ...base } = state;
	return Object.freeze({
		...requestValues,
		...base,
		resources: createResourceResolver(resources, resourceEnvelopes.operations.get(state.operation)!, state.ctx),
	});
}

/**
 * Merge adapter-contributed request values while preserving the runtime-owned context, Request, and resource envelopes.
 *
 * @internal
 */
export function applyPatch<Host extends object, Values extends ServiceRequestValues>(
	state: MutableServiceRequestState<Host, Values>,
	patch: ServiceRequestStatePatch<Values> | undefined,
): MutableServiceRequestState<Host, Values> {
	if (patch === undefined) return state;
	return {
		...state,
		requestValues: {
			...state.requestValues,
			...patch,
		},
	};
}

/**
 * Creates the empty request-value patch used before an adapter contributes values.
 *
 * TypeScript cannot prove that an empty object satisfies an optional mapped
 * type over an unresolved generic key set. The assertion is isolated here;
 * runtime construction contains no keys, so it cannot violate the request-value
 * contract.
 *
 * @internal
 */
export function emptyValuePatch<Values extends ServiceRequestValues>(): ServiceRequestStatePatch<Values> {
	return Object.freeze({}) as ServiceRequestStatePatch<Values>;
}

/** Internal mutable request state used while ordered adapters add validated request values. */
export interface MutableServiceRequestState<
	Host extends object,
	Values extends ServiceRequestValues,
> {
	request: Request;
	readonly host: Host;
	ctx: ServiceExecutionContext;
	readonly resources: ResourceCollection;
	readonly resourceEnvelopes: ResourceEnvelopesType;
	readonly values: ServiceContextStore;
	readonly operation: EffectiveServiceOperation;
	input: ServiceInputValues;
	requestValues: ServiceRequestStatePatch<Values>;
}
