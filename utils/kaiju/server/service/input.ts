/**
 * Parse declared request inputs and enforce the configured body byte limit.
 * The request owner retains cancellation and disposal responsibility for borrowed input.
 * @module
 */
import * as endpoint from '@kaiju-ind/server/endpoint';
import * as requestWire from '@kaiju-ind/http/request';
import type { EffectiveServiceOperation, ServiceInputValues } from './types.ts';

/**
 * Read each compiled input slot under transport policy, then validate it once with its endpoint schema.
 * Typed transport/schema failures become client issues; unexpected reader defects propagate as runtime faults.
 *
 * @internal
 */
export async function parseInputs(
	operation: EffectiveServiceOperation,
	request: Request,
	parsing: requestWire.RequestParsingOptions | undefined,
): Promise<
	| Readonly<{ readonly success: true; readonly input: ServiceInputValues }>
	| Readonly<{ readonly success: false; readonly issues: readonly requestWire.RequestValidationDetail[] }>
> {
	const input: Partial<Record<endpoint.EndpointInputSource, unknown>> = Object.create(null);
	const issues: requestWire.RequestValidationDetail[] = [];
	const maximumBodyBytes = operation.execution.bodyLimit ?? parsing?.maximumBodyBytes;
	for (const { source, slot } of operation.execution.inputs) {
		let raw: unknown;
		try {
			const inputParsing = endpoint.isInput(slot) ? slot.parsing : undefined;
			raw = await rawInput(source, request, operation.path, {
				...(parsing ?? {}),
				...(inputParsing ?? {}),
				...(maximumBodyBytes === undefined ? {} : { maximumBodyBytes }),
			});
		} catch (error) {
			// Only typed wire failures are safe client validation issues. An arbitrary
			// reader or configuration failure may contain private provider diagnostics;
			// let the operation's Internal response retain its cause outside the body.
			if (!(error instanceof requestWire.RequestTransportError)) throw error;
			issues.push(...requestWire.validationDetails(source, error.issues));
			continue;
		}
		const result = await endpoint.match(endpoint.schemaOf(slot), raw);
		if (!result.success) {
			issues.push(...requestWire.validationDetails(source, result.issues));
			continue;
		}
		input[source] = result.value;
	}
	return issues.length === 0
		? Object.freeze({ success: true, input: Object.freeze(input) })
		: Object.freeze({ success: false, issues: Object.freeze(issues) });
}

/**
 * Select the declared request source. JSON/form use bounded memoized parsers; raw forwards the Request itself.
 * Raw consumers own body reading policy unless a compiled body-limit policy already collected it.
 *
 * @internal
 */
async function rawInput(
	source: 'param' | 'query' | 'header' | 'cookie' | 'json' | 'form' | 'raw',
	request: Request,
	routePath: string,
	options: requestWire.RequestParsingOptions,
): Promise<unknown> {
	switch (source) {
		case 'param':
			return requestWire.parseParameters(routePath, new URL(request.url).pathname, options);
		case 'query':
			return requestWire.parseQuery(new URL(request.url).search, options);
		case 'header':
			return requestWire.parseHeaders(request.headers, options);
		case 'cookie':
			return requestWire.parseCookies(request.headers.get('cookie'), options);
		case 'json':
			return await requestWire.parseJson(request, options);
		case 'form':
			return await requestWire.parseForm(request, options);
		case 'raw':
			return request;
	}
}

/** Private sentinel that distinguishes the body-limit rejection from arbitrary handler errors. */
export const bodyTooLarge = Symbol('service-body-too-large');

export const invalidBody = Symbol('service-invalid-body');

/**
 * Collect the actual body under the declared byte bound before middleware, then replay accepted bytes in a new Request.
 * Typed length/size failures become private sentinels; other transport failures still reject.
 *
 * @internal
 */
export async function boundedRequest(
	request: Request,
	limit: number,
): Promise<Request | typeof bodyTooLarge | typeof invalidBody> {
	let bytes: Uint8Array;
	try {
		bytes = await requestWire.readBody(request, { maximumBodyBytes: limit });
	} catch (error) {
		if (!(error instanceof requestWire.RequestTransportError)) throw error;
		if (error.issues.some((issue) => issue.code === 'body-too-large')) return bodyTooLarge;
		if (error.issues.some((issue) => issue.code === 'invalid-content-length')) return invalidBody;
		throw error;
	}
	const init: RequestInit & { readonly duplex: 'half' } = {
		body: new Uint8Array(bytes),
		// Replacing the body must retain the settings accepted by the incoming Request.
		referrer: request.referrer,
		referrerPolicy: request.referrerPolicy,
		signal: request.signal,
		duplex: 'half',
	};
	return new Request(request, init);
}
