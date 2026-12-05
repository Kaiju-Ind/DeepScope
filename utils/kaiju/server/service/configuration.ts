/**
 * Check required host adapters and bind declared observers before accepting requests.
 * All runtime owners share this configuration error identity.
 * @module
 */
import type {
	CompiledService,
	ServiceObserverDefinition,
	ServiceObserverHandler,
	ServiceRequestValues,
	ServiceRuntimeAdapters,
} from './types.ts';

/** Error raised when a compiled service is missing a required runtime adapter. */
export class ServiceRuntimeConfigurationError extends Error {
	/** Explain a missing or incompatible host capability before accepting live requests. */
	constructor(message: string) {
		super(message);
		this.name = 'ServiceRuntimeConfigurationError';
	}
}

/** Index exact observer handlers and reject definitions that cannot be observed at runtime. @internal */
export function observerIndex(
	definitions: readonly ServiceObserverDefinition[],
	handlers: readonly ServiceObserverHandler[],
): ReadonlyMap<ServiceObserverDefinition, ServiceObserverHandler> {
	const expected = new Set(definitions);
	const result = new Map<ServiceObserverDefinition, ServiceObserverHandler>();
	for (const handler of handlers) {
		if (!expected.has(handler.definition)) {
			throw new ServiceRuntimeConfigurationError(
				`Observer ${JSON.stringify(handler.definition.id)} is not imported by this service.`,
			);
		}
		if (result.has(handler.definition)) {
			throw new ServiceRuntimeConfigurationError(
				`Observer ${JSON.stringify(handler.definition.id)} has more than one runtime handler.`,
			);
		}
		result.set(handler.definition, handler);
	}
	for (const definition of definitions) {
		if (!result.has(definition)) {
			throw new ServiceRuntimeConfigurationError(
				`Observer ${JSON.stringify(definition.id)} has no runtime handler.`,
			);
		}
	}
	return result;
}

/**
 * Reject missing authentication, requirement-family, or resilience capabilities before serving traffic.
 * Timeout and body-limit policies run inside this runtime and need no external adapter.
 *
 * @internal
 */
export function validateRuntimeAdapters<Host extends object, Values extends ServiceRequestValues>(
	compiled: CompiledService,
	adapters: ServiceRuntimeAdapters<Host, Values> | undefined,
): void {
	const required = [
		[
			'authentication',
			compiled.operations.some((operation) => operation.authentication.length > 0),
			adapters?.authenticate,
		],
	] as const;
	for (const [name, needed, runtime] of required) {
		if (needed && runtime === undefined) {
			throw new ServiceRuntimeConfigurationError(`Service requires a ${name} runtime.`);
		}
	}

	const activeFamilies = [
		...new Set(compiled.operations.flatMap((operation) => operation.requirements.map((entry) => entry.family))),
	];
	const requirementRuntime = adapters?.requirements;
	if (activeFamilies.length > 0 && requirementRuntime === undefined) {
		throw new ServiceRuntimeConfigurationError(
			`Service requires requirement interpreters for: ${activeFamilies.join(', ')}.`,
		);
	}
	if (requirementRuntime?.unknown !== 'ignore') {
		for (const family of activeFamilies) {
			if (requirementRuntime?.interpreters[family] === undefined) {
				throw new ServiceRuntimeConfigurationError(
					`Service has no interpreter for active requirement family ${JSON.stringify(family)}.`,
				);
			}
		}
	}
	const adapterPolicies = [
		...new Set(
			compiled.operations.flatMap((operation) =>
				operation.resiliency.filter((policy) => policy.type !== 'timeout' && policy.type !== 'body-limit')
			),
		),
	];
	if (adapterPolicies.length === 0) return;
	const runtime = adapters?.resilience;
	if (runtime === undefined) {
		throw new ServiceRuntimeConfigurationError(
			`Service requires a resilience adapter for: ${
				[...new Set(adapterPolicies.map((policy) => policy.type))].join(', ')
			}.`,
		);
	}
	for (const policy of adapterPolicies) {
		if (!runtime.supports(policy)) {
			throw new ServiceRuntimeConfigurationError(`The resilience adapter does not support ${policy.type}.`);
		}
	}
}
