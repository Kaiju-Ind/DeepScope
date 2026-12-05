/**
 * Canonical JSON text and digests for contract bundles.
 *
 * Two programs must agree on the bytes of a bundle before they can agree on its digest. Canonical text sorts object
 * keys by UTF-16 code unit order and writes no whitespace. Committed files use the same order with tab indents and
 * a trailing newline, so diffs stay readable. The Rust crate `kaiju-contract` computes the same digest.
 *
 * @module
 */

/** Sort object keys recursively. Arrays keep their order. */
function sort(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sort);
	if (value === null || typeof value !== 'object') return value;
	const record = value as Record<string, unknown>;
	return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sort(record[key])]));
}

/** Canonical JSON text: sorted keys, no whitespace. The input must be JSON data. */
export function canonical(value: unknown): string {
	return JSON.stringify(sort(value));
}

/** Text of a committed file: sorted keys, tab indent, trailing newline. */
export function stringify(value: unknown): string {
	return JSON.stringify(sort(value), null, '\t') + '\n';
}

/** Lower-case hex SHA-256 of a text's UTF-8 bytes, prefixed `sha256:`. */
export async function digest(text: string): Promise<string> {
	const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
	return 'sha256:' + Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
