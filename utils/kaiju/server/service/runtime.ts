/**
 * Create the Fetch application and own service-wide resources and shutdown.
 * Request execution, transport and resource authority stay with their dedicated owners.
 * @module
 */
import * as http from '../http/mod.ts';
import * as context from '@kaiju-ind/context';
import * as problem from '@kaiju-ind/http/problem';
import type { ResourceCollection } from '@kaiju-ind/capability/resource';
import * as resource from '@kaiju-ind/capability/resource';
import { ServerProblems } from '../problems.ts';
import type {
	CompiledService,
	CreateServiceOptions,
	ServiceRequestValues,
	ServiceRuntime,
	ServiceRuntimeRoute,
} from './types.ts';
import { observerIndex, validateRuntimeAdapters } from './configuration.ts';
import { prepareResourceEnvelopes } from './state.ts';
import { observeOperation } from './request.ts';

/**
 * Create a Fetch application from a checked service plan, without opening a port.
 *
 * Pass application-owned clients through `options.host`; the runtime borrows them.
 * Its Context owns cancellation and the lazy collection owns resources constructed
 * by declared factories. Consume or cancel response bodies, then await disposal
 * to join owned cleanup. An empty host is sufficient when no factory needs clients.
 * An unread incoming body remains borrowed: request teardown starts cancellation
 * without waiting for its source's asynchronous cleanup.
 */
export function create<Host extends object, Values extends ServiceRequestValues = ServiceRequestValues>(
	compiled: CompiledService<import('./types.ts').ServiceDefinition, Host>,
	options: CreateServiceOptions<Host, Values>,
): ServiceRuntime {
	validateRuntimeAdapters(compiled, options.adapters);
	const observers = observerIndex(compiled.definition.observers, options.observers ?? []);
	const resourceEnvelopes = prepareResourceEnvelopes(compiled.operations);
	const serviceContext = context.create({
		id: `service:${compiled.definition.id}`,
		...(options.instrument === undefined ? {} : { instrument: options.instrument }),
	});
	let resources: ResourceCollection;
	try {
		resources = resource.create(compiled.implementation.resources, {
			...(options.environment !== undefined ? { environment: options.environment } : {}),
			...(options.source !== undefined ? { source: options.source } : {}),
			host: options.host,
			ctx: serviceContext,
			...(options.adapters?.requirements === undefined ? {} : { requirements: options.adapters.requirements }),
		});
	} catch (error) {
		void serviceContext[Symbol.asyncDispose]();
		throw error;
	}
	const middlewareByDefinition = new Map(
		compiled.implementation.middleware.map((handler) => [handler.definition, handler] as const),
	);
	let disposed = false;
	/** Every shutdown caller joins this completion, including synchronous cancellation callbacks. */
	let disposal: Promise<void> | undefined;
	const routes = Object.freeze(
		compiled.operations.map((operation) =>
			Object.freeze({
				method: operation.method.toUpperCase(),
				path: operation.path,
				handler(request: Request) {
					if (disposed) return new Response('Service runtime is disposed.', { status: 503 });
					return observeOperation(
						operation,
						request,
						resources,
						serviceContext,
						middlewareByDefinition,
						resourceEnvelopes,
						observers,
						options,
					);
				},
			})
		).sort(compareServiceRoutes),
	);
	const app = http.create({
		routes: routes.map((route) => http.route(route.method, route.path, route.handler)),
		notFound: (request) =>
			http.problemResponse(problem.create(ServerProblems.NotFound, {
				instance: new URL(request.url).pathname,
			})),
	});

	return Object.freeze({
		routes,
		resources,
		fetch(request: Request) {
			if (disposed) return new Response('Service runtime is disposed.', { status: 503 });
			return app.fetch(request);
		},
		/**
		 * Stop admission and join owned cleanup. Repeated calls observe the same completion or failure.
		 *
		 * @internal
		 */
		[Symbol.asyncDispose](): Promise<void> {
			if (disposal !== undefined) return disposal;
			const completion = Promise.withResolvers<void>();
			// Publish the completion before resource cancellation can reenter shutdown.
			disposal = completion.promise;
			disposed = true;
			/** Close declared resources before their service context, including when cleanup fails. */
			const close = async (): Promise<void> => {
				try {
					await resources[Symbol.asyncDispose]();
				} finally {
					await serviceContext[Symbol.asyncDispose]();
				}
			};
			void close().then(completion.resolve, completion.reject);
			return disposal;
		},
	});
}

/** Order routes for adapters whose router resolves handlers by registration order. @internal */
function compareServiceRoutes(
	left: ServiceRuntimeRoute,
	right: ServiceRuntimeRoute,
): number {
	const path = http.compareRouteSpecificity(left.path, right.path);
	if (path !== 0) return -path;
	if (left.path === right.path) {
		if (left.method === 'HEAD' && right.method === 'GET') return -1;
		if (left.method === 'GET' && right.method === 'HEAD') return 1;
	}
	return 0;
}
