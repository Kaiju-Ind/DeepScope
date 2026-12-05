/**
 * Validate declared results and materialize the selected HTTP representation.
 * Keep response producer cleanup separate from negotiation and conditional response selection.
 * @module
 */
import { SchemaValidationError } from '@kaiju-ind/schema';
import { ContextCancelledError } from '@kaiju-ind/context';
import * as json from '@kaiju-ind/collection/record/json';
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as query from '@kaiju-ind/query';
import * as streamReader from '@kaiju-ind/streams/reader';
import * as problem from '@kaiju-ind/http/problem';
import * as response from '@kaiju-ind/http/response';
import * as requestWire from '@kaiju-ind/http/request';
import { ServerProblems } from '../problems.ts';
import type { EffectiveServiceOperation, ServiceStageResult } from './types.ts';

/** Framework-owned problems that a service runtime may produce independently of endpoint declarations. */
const FrameworkProblemDefinitions = Object.freeze(
	Object.values(ServerProblems) satisfies readonly problem.ProblemDefinition[],
);

/**
 * Accept exact declared response/problem definitions and validate their values before materialization.
 * A raw Response requires explicit rawResponse; undeclared output becomes a framework problem.
 * Request cancellation stops waiting for validation and releases unused producers before adapting them.
 *
 * @internal
 */
export async function finalizeResult(
	operation: EffectiveServiceOperation,
	result: ServiceStageResult,
	request: Request,
): Promise<Response> {
	if (request.signal.aborted) {
		discardResult(result, request.signal.reason);
		throw cancellationReason(request.signal);
	}
	if (result instanceof Response) {
		if (operation.operation.rawResponse) return result;
		const cause = new TypeError('Raw Response values require rawResponse: true on the operation.');
		discardResult(result, cause);
		return await toResponse(
			problem.create(ServerProblems.UndeclaredResult, {
				instance: new URL(request.url).pathname,
				cause,
			}),
			request,
		);
	}
	if (response.is(result)) {
		const definition = response.definitionOf(result);
		if (!operation.responses.includes(definition)) {
			const cause = new TypeError(`Undeclared response ${definition.id}.`);
			discardResult(result, cause);
			return await toResponse(
				problem.create(ServerProblems.UndeclaredResult, {
					instance: new URL(request.url).pathname,
					cause,
				}),
				request,
			);
		}
		let prepared: response.ResponseResult;
		try {
			prepared = await raceWithSignal(response.prepare(result), request.signal, result);
		} catch (error) {
			if (request.signal.aborted && error === request.signal.reason) throw error;
			if (!(error instanceof SchemaValidationError) && !(error instanceof TypeError)) throw error;
			return await toResponse(
				problem.create(ServerProblems.UndeclaredResult, {
					instance: new URL(request.url).pathname,
					cause: error,
				}),
				request,
			);
		}
		if (request.signal.aborted) {
			discardResult(prepared, request.signal.reason);
			throw cancellationReason(request.signal);
		}
		const notModified = operation.responses.find((candidate) => candidate.status === 304 && candidate.mode === 'empty');
		if (notModified !== undefined && response.isNotModified(request, result[2])) {
			discardResponseBody(prepared[0]);
			return await toResponse(
				response.create(notModified, undefined, {
					headers: response.conditionalHeaders(result[2]),
				}),
				request,
				operation,
			);
		}
		return await toResponse(prepared, request, operation);
	}
	if (problem.is(result)) {
		const definition = problem.definitionOf(result);
		if (!operation.problems.includes(definition) && !FrameworkProblemDefinitions.includes(definition)) {
			return await toResponse(
				problem.create(ServerProblems.UndeclaredResult, {
					instance: new URL(request.url).pathname,
					cause: new TypeError(`Undeclared problem ${definition.id}.`),
				}),
				request,
			);
		}
		return await toResponse(result, request);
	}
	return await toResponse(
		problem.create(ServerProblems.UndeclaredResult, {
			instance: new URL(request.url).pathname,
			cause: new TypeError('Endpoint handler returned neither a declared tuple nor a Response.'),
		}),
		request,
	);
}

/**
 * Select a stage result or cancellation while observing both eventual outcomes of borrowed work.
 * Preparation also supplies its original result, whose producer is released on failure or cancellation.
 * A distinct late output gets its own cleanup request; the same producer is not released twice.
 * Locked readers keep ownership, and neither validation nor producer cleanup is joined after cancellation.
 *
 * @internal
 */
export async function raceWithSignal<Result extends ServiceStageResult>(
	promise: Promise<Result>,
	signal: AbortSignal,
	original?: response.ResponseResult,
): Promise<Result> {
	return await new Promise<Result>((resolve, reject) => {
		let settled = false;
		let originalDiscarded = false;
		const discardOriginal = (reason: unknown): void => {
			if (original !== undefined && !originalDiscarded) originalDiscarded = discardResult(original, reason);
		};
		const finish = (callback: () => void): void => {
			if (settled) return;
			settled = true;
			signal.removeEventListener('abort', onAbort);
			callback();
		};
		const onAbort = (): void =>
			finish(() => {
				discardOriginal(signal.reason);
				reject(cancellationReason(signal));
			});
		// Observe work even when cancellation was visible before the race began.
		promise.then(
			(value) => {
				if (settled) {
					// A validator may release its borrowed reader before returning or rejecting.
					discardOriginal(signal.reason);
					if (original === undefined || !originalDiscarded || !response.is(value) || value[0] !== original[0]) {
						discardResult(value, signal.reason);
					}
					return;
				}
				finish(() => resolve(value));
			},
			(error) => {
				if (settled) {
					discardOriginal(signal.reason);
					return;
				}
				finish(() => {
					discardOriginal(error);
					reject(error);
				});
			},
		);
		if (signal.aborted) onAbort();
		else signal.addEventListener('abort', onAbort, { once: true });
	});
}

/** Preserve Error identity; wrap other JavaScript reasons in the Context cancellation error. @internal */
function cancellationReason(signal: AbortSignal): Error {
	const reason = signal.reason;
	if (reason instanceof Error) return reason;
	return new ContextCancelledError(reason);
}

/**
 * Materialize a prepared response or problem, attach media/pagination headers, and negotiate Accept.
 * JSON uses bounded inert copying. Streaming values are adapted only after this representation is accepted;
 * native streams keep reader-owned cancellation while text chunks are UTF-8 encoded.
 *
 * @internal
 */
export async function toResponse(
	result: response.ResponseResult | problem.ProblemResult,
	request: Request,
	operation?: EffectiveServiceOperation,
	negotiate = true,
): Promise<Response> {
	const resolved = response.is(result)
		? response.finalize(result, {
			url: request.url,
			...(operation === undefined ? {} : { pagination: paginationParameters(operation, result[0]) }),
		})
		: { body: result[0], status: result[1], headers: result[2] };
	let body = resolved.body;
	let headers = resolved.headers;
	const contentType = responseContentType(result, headers);
	if (contentType !== undefined && !hasHeader(headers, 'Content-Type')) {
		headers = response.mergeHeaders(headers, { 'Content-Type': contentType });
	}
	if (negotiate && response.is(result) && contentType !== undefined && body !== null && body !== undefined) {
		headers = response.mergeHeaders(headers, {
			Vary: response.mergeVary(response.headerValues(headers, 'Vary')[0], 'Accept'),
		});
		try {
			requestWire.negotiateContent(request.headers.get('accept'), [contentType.split(';', 1)[0]!]);
		} catch (error) {
			if (
				error instanceof requestWire.RequestTransportError &&
				error.issues.some((issue) => issue.code === 'not-acceptable')
			) {
				discardResponseBody(body, error);
				return await toResponse(
					problem.create(ServerProblems.NotAcceptable, {
						detail: `This operation produces ${contentType.split(';', 1)[0]}.`,
						instance: new URL(request.url).pathname,
						extensions: { supported: [contentType.split(';', 1)[0]] },
						headers: { Vary: 'Accept' },
					}),
					request,
					undefined,
					false,
				);
			}
			throw error;
		}
	}
	if (isAsyncIterable(body)) body = streamFromAsync(body);
	let bodyInit: BodyInit | null;
	const mode = response.is(result) ? response.definitionOf(result).mode : 'body';
	if (response.isContentlessStatus(resolved.status) || mode === 'empty' || mode === 'redirect') bodyInit = null;
	else if (
		mode !== 'stream' && mode !== 'download' && mode !== 'html' && contentType !== undefined &&
		/^application\/(?:[a-z0-9!#$&^_.+-]+\+)?json(?:\s*;|$)/i.test(contentType)
	) {
		// JSON values are validated before serialization so getters, toJSON, Dates and undefined cannot silently change the wire contract.
		bodyInit = JSON.stringify(json.copy(body));
	} else if (body === null || body === undefined) bodyInit = null;
	else if (
		typeof body === 'string' || body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body) ||
		body instanceof ReadableStream
	) {
		bodyInit = body as BodyInit;
	} else {
		bodyInit = JSON.stringify(body);
	}
	return new Response(bodyInit, {
		status: resolved.status,
		headers: response.toHeaders(headers),
	});
}

/**
 * Prefer an explicit Content-Type, then use the declared response media type or problem JSON default.
 *
 * @internal
 */
function responseContentType(
	result: response.ResponseResult | problem.ProblemResult,
	headers: response.ResponseHeaders,
): string | undefined {
	const explicit = response.headerValues(headers, 'Content-Type')[0];
	if (explicit !== undefined) return explicit;
	if (problem.is(result)) return 'application/problem+json; charset=utf-8';
	return response.mediaType(response.definitionOf(result));
}

/**
 * Read link parameter names from the operation's declared Query input rather than inventing default spellings.
 *
 * @internal
 */
function paginationParameters(
	operation: EffectiveServiceOperation,
	body: unknown,
): Partial<response.PaginationParameters> {
	const slot = operation.operation.inputs.query ?? operation.endpoint.inputs.query;
	if (!slot) return Object.freeze({});
	const schema = endpoint.schemaOf(slot);
	if (!query.is(schema)) return Object.freeze({});
	const pageKind = typeof body === 'object' && body !== null && 'kind' in body
		? (body as { readonly kind?: unknown }).kind
		: undefined;
	if (pageKind !== 'cursor' && pageKind !== 'offset') return Object.freeze({});
	return query.paginationParameters(schema, pageKind) ?? Object.freeze({});
}

/**
 * Recognize the async-iterator property used by the response adapter; consumption still invokes the source.
 *
 * @internal
 */
function isAsyncIterable(value: unknown): value is AsyncIterable<string | Uint8Array> {
	return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

/**
 * Release an authored result that cannot become the selected HTTP response.
 * Cancellation and declaration rejection share the existing producer policy:
 * leave locked readers with their owner, contain failures, and never join cleanup.
 * Return whether cleanup was attempted so preparation can recognize an identical late producer.
 *
 * @internal
 */
export function discardResult(result: ServiceStageResult, reason?: unknown): boolean {
	try {
		if (result instanceof Response) return discardResponseBody(result.body, reason);
		if (response.is(result)) return discardResponseBody(result[0], reason);
	} catch {
		// A custom Response getter must not replace cancellation or create an unhandled late rejection.
		return true;
	}
	return false;
}

/**
 * Request cleanup of a discarded representation without reading it or joining producer work.
 * An existing reader keeps ownership. Producer failures cannot replace the selected HTTP result.
 * A locked reader returns false so a later transfer can request cleanup once the owner releases it.
 *
 * @internal
 */
function discardResponseBody(body: unknown, reason?: unknown): boolean {
	try {
		if (body instanceof ReadableStream) {
			if (body.locked) return false;
			void body.cancel(reason).catch(() => {});
			return true;
		} else if (isAsyncIterable(body)) {
			void Promise.resolve(body[Symbol.asyncIterator]().return?.(reason)).catch(() => {});
			return true;
		}
	} catch {
		// Iterator acquisition and return can throw synchronously; the replacement response stays authoritative.
		return true;
	}
	return false;
}

/**
 * Pull one iterator value per response demand and UTF-8 encode string chunks.
 * Native streams use the shared reader owner so cancellation can interrupt a pending read and release its lock.
 * Other iterators receive return; that cannot interrupt an arbitrary next that ignores cancellation.
 *
 * @internal
 */
function streamFromAsync(iterable: AsyncIterable<string | Uint8Array>): ReadableStream<Uint8Array> {
	const reader = iterable instanceof ReadableStream ? streamReader.open<string | Uint8Array>(iterable) : undefined;
	const iterator = reader === undefined ? iterable[Symbol.asyncIterator]() : {
		/** Retain native read ownership while the response adapter normalizes each chunk. */
		next: () => reader.read(),
		/** Join accepted-body cleanup; the shared owner releases its native lock before waiting. */
		async return(reason: unknown) {
			const completion = await reader.close(reason);
			if (completion.status === 'failed') throw completion.error;
			return { done: true, value: undefined };
		},
	};
	const encoder = new TextEncoder();
	return new ReadableStream<Uint8Array>({
		/**
		 * Pulls the next value only when the compiled service runtime is ready to accept it.
		 *
		 * @internal
		 */
		async pull(controller) {
			const { done, value } = await iterator.next();
			if (done) controller.close();
			else controller.enqueue(typeof value === 'string' ? encoder.encode(value) : value);
		},
		/**
		 * Closes the source iterator when the response stream is cancelled by the compiled service runtime.
		 *
		 * @internal
		 */
		async cancel(reason) {
			await iterator.return?.(reason);
		},
	});
}

/**
 * Check header names case-insensitively before adding a default media type.
 *
 * @internal
 */
function hasHeader(headers: response.ResponseHeaders, name: string): boolean {
	const lower = name.toLowerCase();
	return Object.keys(headers).some((candidate) => candidate.toLowerCase() === lower);
}
