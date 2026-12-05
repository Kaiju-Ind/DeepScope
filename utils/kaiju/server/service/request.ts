/**
 * Execute the compiled request stages and own their context until the response body ends.
 * This owner keeps cancellation, middleware, adapters and completion observation in order.
 * @module
 */
import * as fault from '@kaiju-ind/result/fault';
import * as effect from '@kaiju-ind/capability/effect';
import * as http from '../http/mod.ts';
import * as context from '@kaiju-ind/context';
import type { Context, Owned } from '@kaiju-ind/context';
import type { MiddlewareDefinition, MiddlewareHandler } from '@kaiju-ind/server/middleware';
import * as problem from '@kaiju-ind/http/problem';
import * as response from '@kaiju-ind/http/response';
import type { ResourceCollection } from '@kaiju-ind/capability/resource';
import * as resource from '@kaiju-ind/capability/resource';
import * as requestWire from '@kaiju-ind/http/request';
import * as requirements from '@kaiju-ind/capability/requirement';
import { ServerProblems } from '../problems.ts';
import type {
	CreateServiceOptions,
	EffectiveServiceOperation,
	ServiceContextStore,
	ServiceExecutionContext,
	ServiceObserverDefinition,
	ServiceObserverEvent,
	ServiceObserverEventKind,
	ServiceObserverHandler,
	ServiceRequestState,
	ServiceRequestStatePatch,
	ServiceRequestValues,
	ServiceStageResult,
} from './types.ts';
import * as telemetry from '@kaiju-ind/telemetry/instrument';
import { applyPatch, createContextStore, createResourceResolver, emptyValuePatch, freezeState } from './state.ts';
import type { MutableServiceRequestState, ResourceEnvelopesType } from './state.ts';
import { bodyTooLarge, boundedRequest, invalidBody, parseInputs } from './input.ts';
import { finalizeResult, raceWithSignal, toResponse } from './response.ts';
import { ServiceRuntimeConfigurationError } from './configuration.ts';

/** Share immutable fallback configuration while every request retains its own requirement scope. @internal */
const DefaultRequirementRuntime = Object.freeze(
	{
		interpreters: Object.freeze({}),
		unknown: 'reject',
	} satisfies requirements.RequirementRuntime,
);

/** An absent adapter contributes no request values or failure; its immutable result has no request authority. */
const EmptyAdapterResult = Promise.resolve(Object.freeze({}));

/**
 * Execute one compiled service operation as a finite request.
 *
 * ```text
 * Request
 *   -> correlation + Context
 *   -> request middleware
 *   -> authentication
 *   -> parse and validate input
 *   -> after-validation middleware + admission policies
 *   -> requirements + operation policies
 *   -> endpoint handler
 *   -> validate declared result
 *   -> response middleware
 *   -> Response headers available
 *   -> body EOF / cancellation / error
 *   -> request-context disposal + completion observation
 *
 * any declared failure -> mapped HTTP problem
 * any unexpected fault -> runtime fault handling
 * ```
 *
 * The function uses only definitions and implementations selected by the
 * compiled service. Request-local state stays inside the request context.
 *
 * @internal
 */
async function serveOperation<Host extends object, Values extends ServiceRequestValues>(
	operation: EffectiveServiceOperation,
	request: Request,
	resources: ResourceCollection,
	serviceContext: Context,
	middlewareByDefinition: ReadonlyMap<MiddlewareDefinition, MiddlewareHandler>,
	resourceEnvelopes: ResourceEnvelopesType,
	observers: ReadonlyMap<ServiceObserverDefinition, ServiceObserverHandler>,
	options: CreateServiceOptions<Host, Values>,
): Promise<Response> {
	// An empty observer declaration needs no event snapshot or async emission.
	// Response completion still owns request cleanup whether observation exists or not.
	const observed = operation.service.observers.length > 0;
	let prepared: PreparedServiceRequestType;
	try {
		prepared = await prepareRequest(operation, request, serviceContext, options);
	} catch (error) {
		const setupError = error instanceof ServiceRequestSetupError
			? error
			: new ServiceRequestSetupError(normalizeError(error));
		const cause = setupError.cause instanceof Error ? setupError.cause : setupError;
		if (observed) {
			await emitObservers(
				operation.service.observers,
				observers,
				serviceEvent(
					'failed',
					operation,
					request,
					setupError.correlation,
					{ error: cause },
				),
			);
		}
		const result = http.problemResponse(problem.create(ServerProblems.Internal, {
			instance: new URL(request.url).pathname,
			cause,
		}));
		return setupError.requestId === undefined
			? result
			: http.withHeaders(result, { 'X-Request-ID': setupError.requestId });
	}
	const { requestId, requestContext, requestRequirements, values } = prepared;
	if (observed) {
		await emitObservers(operation.service.observers, observers, serviceEvent('started', operation, request, prepared));
	}
	let activeRequest = request;
	let mutableState: MutableServiceRequestState<Host, Values> = {
		request: activeRequest,
		host: options.host,
		ctx: requestRequirements,
		input: Object.freeze({}),
		resources,
		resourceEnvelopes,
		values,
		operation,
		requestValues: emptyValuePatch<Values>(),
	};
	let disposed = false;
	/** Release request authority once; response completion, rather than header creation, owns normal disposal. */
	const disposeRequest = async (): Promise<void> => {
		if (disposed) return;
		disposed = true;
		await requestContext[Symbol.asyncDispose]();
		try {
			await requestWire.disposeMemo(activeRequest);
		} catch { /* cleanup remains best effort */ }
		if (activeRequest !== request) {
			try {
				await requestWire.disposeMemo(request);
			} catch { /* cleanup remains best effort */ }
		}
	};
	/** Attach correlation now and defer request teardown until the response body reaches a terminal outcome. */
	const finish = async (httpResponse: Response): Promise<Response> => {
		const completedResponse = http.withHeaders(httpResponse, { 'X-Request-ID': requestId });
		if (observed) {
			await emitObservers(
				operation.service.observers,
				observers,
				serviceEvent(
					'response',
					operation,
					activeRequest,
					prepared,
					{ status: completedResponse.status },
				),
			);
		}
		return response.onComplete(completedResponse, async (completion) => {
			await disposeRequest();
			const kind: ServiceObserverEventKind = completion.outcome === 'completed'
				? 'completed'
				: completion.outcome === 'cancelled'
				? 'aborted'
				: 'failed';
			if (observed) {
				await emitObservers(
					operation.service.observers,
					observers,
					serviceEvent(
						kind,
						operation,
						activeRequest,
						prepared,
						{
							status: completedResponse.status,
							responseBytes: completion.bytes,
							completion: Object.freeze({ outcome: completion.outcome, bytes: completion.bytes }),
							...(completion.reason === undefined ? {} : { error: completion.reason }),
						},
					),
				);
			}
		});
	};

	try {
		// Readers and middleware share the earliest owned deadline, including stalled bodies.
		// Reuse the borrowed stream where Fetch permits it; otherwise adopt the existing byte body.
		const originalBody = request.body;
		const scopedInit: RequestInit & { readonly duplex: 'half' } = {
			// Fetch forbids a stream override for no-cors or keepalive requests.
			...(request.mode === 'no-cors' || request.keepalive ? {} : { body: originalBody }),
			// A nonempty RequestInit otherwise resets these two existing settings.
			referrer: request.referrer,
			referrerPolicy: request.referrerPolicy,
			signal: requestContext.signal,
			duplex: 'half',
		};
		const scopedRequest = new Request(request, scopedInit);
		activeRequest = scopedRequest;
		// Keep the scoped Request reachable from its owner while a body read waits.
		// Node's Request signal follows its source through weak references; the
		// pending read alone need not retain that follower until the deadline fires.
		const cancelRequestInputs = (): void => {
			const scopedBody = scopedRequest.body;
			const reason = requestContext.signal.reason;
			// A locked reader owns cancellation through the forwarded signal. An
			// unread body still needs cancellation when the request lifetime ends.
			cancelUnreadBody(scopedBody, reason);
			// Some hosts retain a distinct unused branch when adopting a body.
			if (originalBody !== scopedBody) cancelUnreadBody(originalBody, reason);
		};
		if (requestContext.signal.aborted) cancelRequestInputs();
		else {
			requestContext.signal.addEventListener('abort', cancelRequestInputs, { once: true });
			requestContext.defer(() => requestContext.signal.removeEventListener('abort', cancelRequestInputs));
		}
		mutableState = { ...mutableState, request: activeRequest };
		context.check(requestContext);
		const bodyLimit = operation.execution.bodyLimit;
		if (bodyLimit !== undefined && request.body !== null) {
			const bounded = await boundedRequest(activeRequest, bodyLimit);
			if (bounded === bodyTooLarge) {
				return await finish(
					await toResponse(
						problem.create(ServerProblems.BodyTooLarge, {
							detail: `The request body exceeds ${bodyLimit} bytes.`,
							instance: new URL(request.url).pathname,
						}),
						activeRequest,
					),
				);
			}
			if (bounded === invalidBody) {
				return await finish(
					await toResponse(
						problem.create(ServerProblems.InvalidRequest, {
							detail: 'The Content-Length header is invalid.',
							instance: new URL(request.url).pathname,
						}),
						activeRequest,
					),
				);
			}
			activeRequest = bounded;
			mutableState = { ...mutableState, request: activeRequest };
		}

		const pipeline = runMiddleware(
			operation.middleware.wholeRequest,
			mutableState,
			middlewareByDefinition,
			async () =>
				await runMiddleware(
					operation.middleware.beforeValidation,
					mutableState,
					middlewareByDefinition,
					async () => await authenticateAndValidate(),
				),
		);
		const result = await raceWithSignal(pipeline, requestContext.signal);
		return await finish(await finalizeResult(operation, result, activeRequest));
	} catch (error) {
		if (request.signal.aborted) {
			if (observed) {
				await emitObservers(
					operation.service.observers,
					observers,
					serviceEvent(
						'aborted',
						operation,
						activeRequest,
						prepared,
						{ error: request.signal.reason ?? error },
					),
				);
			}
			await disposeRequest();
			throw request.signal.reason ?? new DOMException('Request aborted.', 'AbortError');
		}
		if (observed) {
			await emitObservers(
				operation.service.observers,
				observers,
				serviceEvent(
					'failed',
					operation,
					activeRequest,
					prepared,
					{ error },
				),
			);
		}
		if (error instanceof context.ContextDeadlineExceededError) {
			return await finish(
				await toResponse(
					problem.create(ServerProblems.DeadlineExceeded, {
						instance: new URL(request.url).pathname,
						cause: error,
					}),
					activeRequest,
				),
			);
		}
		return await finish(
			await toResponse(
				problem.create(
					error instanceof resource.UnavailableError ? ServerProblems.RuntimeUnavailable : ServerProblems.Internal,
					{
						instance: new URL(request.url).pathname,
						cause: error,
					},
				),
				activeRequest,
			),
		);
	}

	/**
	 * Authenticate before parsing endpoint input, then enter after-validation middleware.
	 * Admission policies wrap requirement enforcement; operation policies wrap each handler attempt.
	 * A retry repeats around-operation middleware and the handler, not authentication or input parsing.
	 *
	 * @internal
	 */
	async function authenticateAndValidate(): Promise<ServiceStageResult> {
		const authentication = await runAdapter(
			options.adapters?.authenticate,
			operation.authentication,
			mutableState,
		);
		if (authentication.result !== undefined) return authentication.result;
		mutableState = applyPatch(mutableState, authentication.patch);

		const parsed = await parseInputs(operation, activeRequest, options.requestParsing);
		if (!parsed.success) {
			const unsupported = parsed.issues.some((issue) => issue.code === 'unsupported-content-type');
			return problem.create(unsupported ? ServerProblems.UnsupportedMediaType : ServerProblems.InvalidRequest, {
				detail: unsupported
					? 'The request Content-Type is not supported by this operation.'
					: 'One or more request values are invalid.',
				instance: new URL(request.url).pathname,
				extensions: { issues: parsed.issues },
			});
		}
		mutableState = { ...mutableState, input: parsed.input };

		return await runMiddleware(
			operation.middleware.afterValidation,
			mutableState,
			middlewareByDefinition,
			async () => {
				/** Bind validated request state and requirements before admitting any retryable handler attempt. */
				const enterOperation = async (): Promise<ServiceStageResult> => {
					let executionContext = mutableState.ctx;
					// Expose validated request state as one service-specific view. Permission
					// providers can inspect it without making @kaiju-ind/authz/permission depend on HTTP.
					executionContext = context.view(executionContext, {
						service: freezeState(mutableState),
					}) as typeof executionContext;
					executionContext = requirements.bind(executionContext, operation.reachableRequirements);
					executionContext = options.requirementContext?.(
						executionContext,
						freezeState(mutableState),
						operation.reachableRequirements,
					) ?? executionContext;
					await requirements.apply(executionContext, operation.requirements);
					mutableState = { ...mutableState, ctx: executionContext };

					/** Each retry reenters only around-operation middleware and the exact endpoint handler. */
					const runAttempt = async (): Promise<ServiceStageResult> =>
						await runMiddleware(
							operation.middleware.aroundOperation,
							mutableState,
							middlewareByDefinition,
							async () =>
								await operation.handler.handle({
									...mutableState.requestValues,
									request: activeRequest,
									host: options.host,
									input: mutableState.input,
									resources: createResourceResolver(
										resources,
										resourceEnvelopes.operations.get(operation)!,
										executionContext,
									),
									ctx: executionContext,
								}),
						);
					return await runResilienceStage(operation, 'operation', mutableState, options, runAttempt);
				};

				return await runResilienceStage(operation, 'admission', mutableState, options, enterOperation);
			},
		);
	}
}

/**
 * Apply the compiled policies for admission or an operation attempt.
 * Empty stages forward the downstream promise. Active policies receive a frozen
 * request-state view and may retry or replace the result through the configured
 * adapter. Synchronous adapter failures remain rejections of this stage.
 *
 * @internal
 */
function runResilienceStage<Host extends object, Values extends ServiceRequestValues>(
	operation: EffectiveServiceOperation,
	stage: 'admission' | 'operation',
	state: MutableServiceRequestState<Host, Values>,
	options: CreateServiceOptions<Host, Values>,
	next: () => Promise<ServiceStageResult>,
): Promise<ServiceStageResult> {
	try {
		const policies = stage === 'admission' ? operation.execution.admission : operation.execution.operation;
		// An absent stage cannot inspect or replace its downstream result.
		return policies.length === 0
			? next()
			: Promise.resolve(options.adapters!.resilience!.run(policies, freezeState(state), next));
	} catch (error) {
		return Promise.reject(error);
	}
}

/** Request state prepared before the compiled middleware and handler pipeline starts. @internal */
interface PreparedServiceRequestType {
	readonly requestId: string;
	readonly traceId: string;
	readonly spanId: string;
	readonly requestContext: Owned;
	readonly requestRequirements: ServiceExecutionContext;
	readonly values: ServiceContextStore;
}

/** Setup error that preserves a request ID when correlation succeeded before setup failed. @internal */
class ServiceRequestSetupError extends Error {
	readonly correlation: Readonly<{ readonly requestId?: string; readonly traceId?: string; readonly spanId?: string }>;

	/** Keep correlation fields already established before setup failed, while retaining the original cause. */
	constructor(
		cause: Error,
		correlation: Readonly<{ readonly requestId?: string; readonly traceId?: string; readonly spanId?: string }> = Object
			.freeze({}),
	) {
		super('Service request setup failed.', { cause });
		this.name = 'ServiceRequestSetupError';
		this.correlation = Object.freeze({ ...correlation });
	}

	/** Supply the known request ID to error reporting even though no complete request context was created. */
	get requestId(): string | undefined {
		return this.correlation.requestId;
	}
}

/** Prepare request-local context and requirements, releasing partial ownership if setup fails. @internal */
async function prepareRequest<Host extends object, Values extends ServiceRequestValues>(
	operation: EffectiveServiceOperation,
	request: Request,
	serviceContext: Context,
	options: CreateServiceOptions<Host, Values>,
): Promise<PreparedServiceRequestType> {
	let requestId: string | undefined;
	let traceId: string | undefined;
	let spanId: string | undefined;
	let requestContext: Owned | undefined;
	try {
		const timeout = operation.execution.timeout;
		const correlation = await requestWire.correlation(
			request,
			options.requestId === undefined ? {} : { requestId: options.requestId },
		);
		requestId = correlation.requestId;
		traceId = options.traceId?.(request) ?? correlation.traceId;
		spanId = correlation.spanId;
		const clock = serviceContext.clock;
		requestContext = context.child(serviceContext, {
			id: requestId,
			...(traceId !== undefined ? { traceId } : {}),
			signal: request.signal,
			...(timeout === undefined ? {} : { deadline: clock.now().add(timeout) }),
		});
		const values = createContextStore();
		const requirementRuntime = options.adapters?.requirements ?? DefaultRequirementRuntime;
		const requestEffects = effect.scope(requestContext, {
			effects: operation.effects,
			...(options.adapters?.effect === undefined ? {} : { emitter: options.adapters.effect }),
		});
		const requestRequirements = requirements.scope(requestEffects, {
			interpreters: requirementRuntime.interpreters,
			unknown: requirementRuntime.unknown,
		});
		return Object.freeze({ requestId, traceId, spanId, requestContext, requestRequirements, values });
	} catch (error) {
		cancelUnreadBody(request.body, error);
		if (requestContext !== undefined) {
			try {
				await requestContext[Symbol.asyncDispose]();
			} catch { /* preserve the setup failure */ }
		}
		try {
			await requestWire.disposeMemo(request);
		} catch { /* cleanup remains best effort */ }
		throw new ServiceRequestSetupError(normalizeError(error), { requestId, traceId, spanId });
	}
}

/**
 * Start cancellation of an unread input without joining caller-owned source cleanup.
 * A locked reader owns cancellation; a slow or rejected source callback cannot replace the response.
 *
 * @internal
 */
function cancelUnreadBody(body: ReadableStream<Uint8Array> | null, reason: unknown): void {
	if (body !== null && !body.locked) void body.cancel(reason).catch(() => {});
}

/** Await selected observers in declaration order and contain their failures; observers must bound their own latency. @internal */
async function emitObservers(
	definitions: readonly ServiceObserverDefinition[],
	handlers: ReadonlyMap<ServiceObserverDefinition, ServiceObserverHandler>,
	value: ServiceObserverEvent,
): Promise<void> {
	for (const definition of definitions) {
		if (!definition.events.includes(value.kind)) continue;
		const handler = handlers.get(definition);
		if (!handler) continue;
		try {
			await handler.handle(value);
		} catch {
			// Diagnostics are observational. A broken observer must not change the
			// service response, cancellation, or cleanup contract.
		}
	}
}

/** Project route/correlation metadata without headers or bodies. Error names/messages remain sensitive caller diagnostics. @internal */
function serviceEvent(
	kind: ServiceObserverEventKind,
	operation: EffectiveServiceOperation,
	request: Request,
	correlation:
		| Readonly<{ readonly requestId?: string; readonly traceId?: string; readonly spanId?: string }>
		| undefined,
	details: Readonly<{
		readonly status?: number;
		readonly responseBytes?: number;
		readonly completion?: Readonly<{ readonly outcome: 'completed' | 'cancelled' | 'errored'; readonly bytes: number }>;
		readonly error?: unknown;
	}> = Object.freeze({}),
): ServiceObserverEvent {
	const normalized = details.error === undefined ? undefined : normalizeError(details.error);
	return Object.freeze({
		kind,
		serviceId: operation.service.id,
		...(correlation?.requestId === undefined ? {} : { requestId: correlation.requestId }),
		...(correlation?.traceId === undefined ? {} : { traceId: correlation.traceId }),
		...(correlation?.spanId === undefined ? {} : { spanId: correlation.spanId }),
		method: request.method.toUpperCase(),
		path: operation.path,
		endpointId: operation.endpoint.id,
		operationId: operation.operation.operationId,
		...(details.status === undefined ? {} : { status: details.status }),
		...(details.responseBytes === undefined ? {} : { responseBytes: details.responseBytes }),
		...(details.completion === undefined ? {} : { completion: details.completion }),
		...(normalized === undefined
			? {}
			: { error: Object.freeze({ name: normalized.name, message: normalized.message }) }),
	});
}

/**
 * Run one compiled middleware stage with a request-local continuation guard.
 * Empty stages forward the final promise. Each declared middleware resolves by
 * exact definition identity and borrows only its prepared resource envelope.
 * Calling a continuation twice rejects before downstream work repeats.
 *
 * @internal
 */
function runMiddleware<Host extends object, Values extends ServiceRequestValues>(
	definitions: readonly MiddlewareDefinition[],
	state: MutableServiceRequestState<Host, Values>,
	handlers: ReadonlyMap<MiddlewareDefinition, MiddlewareHandler>,
	final: () => Promise<ServiceStageResult>,
): Promise<ServiceStageResult> {
	if (definitions.length === 0) {
		try {
			context.check(state.ctx);
			return final();
		} catch (error) {
			return Promise.reject(error);
		}
	}
	let index = -1;
	/** Advance one monotonic continuation index before entering user code to reject reentrant duplicate next calls. */
	const dispatch = async (position: number): Promise<ServiceStageResult> => {
		context.check(state.ctx);
		if (position <= index) throw new TypeError('Middleware called next() more than once.');
		index = position;
		const definition = definitions[position];
		if (!definition) return await final();
		const handler = handlers.get(definition);
		if (!handler) throw new ServiceRuntimeConfigurationError(`Middleware ${definition.id} has no runtime handler.`);
		return await handler.handle({
			request: state.request,
			host: state.host,
			values: state.values,
			resources: createResourceResolver(
				state.resources,
				state.resourceEnvelopes.middleware.get(definition)!,
				state.ctx,
			),
			ctx: state.ctx,
		}, async () => await dispatch(position + 1)) as ServiceStageResult;
	};
	return dispatch(0);
}

/**
 * Apply declared runtime capabilities to a frozen request-state view.
 * An empty declaration shares a frozen empty result that contains no request
 * authority. Active adapters may return a value patch or a problem; their
 * synchronous failures become rejections without changing failure identity.
 *
 * @internal
 */
function runAdapter<Host extends object, Values extends ServiceRequestValues, Definition>(
	runtime:
		| ((
			definitions: readonly Definition[],
			state: ServiceRequestState<Host, Values>,
		) => Promise<ServiceRequestStatePatch<Values> | problem.ProblemResult | void>)
		| undefined,
	definitions: readonly Definition[],
	state: MutableServiceRequestState<Host, Values>,
	required = true,
): Promise<Readonly<{ readonly patch?: ServiceRequestStatePatch<Values>; readonly result?: problem.ProblemResult }>> {
	if (definitions.length === 0) return EmptyAdapterResult;
	if (!runtime) {
		if (required) {
			return Promise.reject(
				new ServiceRuntimeConfigurationError('A required service runtime adapter was not supplied.'),
			);
		}
		return EmptyAdapterResult;
	}
	try {
		return Promise.resolve(runtime(definitions, freezeState(state))).then((result) => {
			if (problem.is(result)) return Object.freeze({ result });
			return result === undefined ? EmptyAdapterResult : Object.freeze({ patch: result });
		});
	} catch (error) {
		return Promise.reject(error);
	}
}

/** Normalize JavaScript's unrestricted thrown values before exposing them to host callbacks. */
function normalizeError(reason: unknown): Error {
	return reason instanceof Error ? reason : new Error(fault.message(reason), { cause: reason });
}

/** Measure response availability. Body streaming and request cleanup retain their existing owners. */
export async function observeOperation<Host extends object, Values extends ServiceRequestValues>(
	operation: EffectiveServiceOperation,
	request: Request,
	resources: ResourceCollection,
	serviceContext: Context,
	middlewareByDefinition: ReadonlyMap<MiddlewareDefinition, MiddlewareHandler>,
	resourceEnvelopes: ResourceEnvelopesType,
	observers: ReadonlyMap<ServiceObserverDefinition, ServiceObserverHandler>,
	options: CreateServiceOptions<Host, Values>,
): Promise<Response> {
	return await telemetry.get(serviceContext).span('server.request', { method: request.method }, async (observation) => {
		const result = await serveOperation(
			operation,
			request,
			resources,
			serviceContext,
			middlewareByDefinition,
			resourceEnvelopes,
			observers,
			options,
		);
		if (result.status >= 500) observation.fail(new Error(`Server response failed with status ${result.status}.`));
		return result;
	});
}
