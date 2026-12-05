/**
 * Declared meter attributes.
 *
 * Attributes are the dimensions of a reading: the route, the region, the proxy kind. Without a declaration, two
 * writers can name one dimension two ways, and an ID used as an attribute can create millions of rollup groups.
 * A meter can declare its attributes:
 *
 * | Rule | When it applies | What happens |
 * | --- | --- | --- |
 * | Type | A declared attribute has the wrong type | `record()` throws; the writer has a bug |
 * | Required | A required attribute is missing | `record()` throws |
 * | Unknown | An attribute is not declared | It is kept, and one telemetry warning is sent per meter and name |
 * | Low cardinality | A `low` attribute gets more than `limit` distinct values in one hour | New values become `other`, with one warning |
 * | Deprecated | An old attribute name is written | Its value is also written under the `use` name, so readers can move |
 *
 * Unknown attributes are kept, not rejected, so a newer writer never breaks an older reader.
 *
 * @module
 */

/** Declaration of one attribute. */
export interface AttributeSpec {
	/** Value type. `integer` means a safe integer number. */
	readonly type: 'string' | 'integer' | 'boolean';
	/** The attribute must be present on every reading. */
	readonly required?: boolean;
	/**
	 * `low` (default for strings): at most `limit` distinct values per meter per hour; rollups may group by it.
	 * `high`: identifiers such as an operation id; rollups must not group by it.
	 */
	readonly cardinality?: 'low' | 'high';
	/** Distinct values per hour for a `low` attribute. Default 64. */
	readonly limit?: number;
	/** The attribute is being renamed or removed. */
	readonly deprecated?: { readonly since: string; readonly use?: string };
}

/** Attribute declarations of one meter, by name. */
export type AttributeSchemaType = Readonly<Record<string, AttributeSpec>>;

/** Scalar attribute values a reading can carry. */
export type AttributeValues = Readonly<Record<string, string | number | boolean>>;

/** Replacement value for a low-cardinality attribute over its limit. */
export const overflow = 'other';

const hourMs = 3_600_000;

/** Per-meter state for cardinality windows and one-time warnings. */
export interface AttributeState {
	/** Start of the current hour window, in milliseconds. */
	window: number;
	/** Distinct values seen in this window, per low-cardinality attribute. */
	readonly seen: Map<string, Set<string | number | boolean>>;
	/** Warnings already sent, so each is sent once. */
	readonly warned: Set<string>;
}

/** Create empty state for one meter. */
export function state(): AttributeState {
	return { window: 0, seen: new Map(), warned: new Set() };
}

/** Reject a declaration that cannot be applied. */
export function assert(declared: AttributeSchemaType): void {
	for (const [name, spec] of Object.entries(declared)) {
		if (!['string', 'integer', 'boolean'].includes(spec.type)) {
			throw new TypeError(`Attribute ${name} needs type string, integer or boolean.`);
		}
		if (spec.limit !== undefined && (!Number.isSafeInteger(spec.limit) || spec.limit < 1)) {
			throw new TypeError(`Attribute ${name} needs a positive integer limit.`);
		}
		if (spec.deprecated?.use !== undefined && declared[spec.deprecated.use] === undefined) {
			throw new TypeError(`Attribute ${name} names undeclared replacement ${spec.deprecated.use}.`);
		}
	}
}

/**
 * Apply the declaration to the attributes of one reading at write time.
 *
 * @param now Clock time in milliseconds, for the hourly cardinality window.
 * @returns The attributes to record, and the names of new warnings to report once.
 * @throws {TypeError} When a declared attribute has the wrong type or a required one is missing.
 */
export function apply(
	declared: AttributeSchemaType,
	attributes: AttributeValues | undefined,
	memory: AttributeState,
	now: number,
): { readonly attributes: AttributeValues | undefined; readonly warnings: readonly string[] } {
	const output: Record<string, string | number | boolean> = { ...attributes };
	const warnings: string[] = [];
	const warn = (key: string) => {
		if (memory.warned.has(key)) return;
		memory.warned.add(key);
		warnings.push(key);
	};
	if (now - memory.window >= hourMs) {
		memory.window = now - (now % hourMs);
		memory.seen.clear();
	}
	for (const [name, spec] of Object.entries(declared)) {
		// Expand: a value written under a deprecated name is also written under its replacement.
		const use = spec.deprecated?.use;
		if (use !== undefined && output[name] !== undefined && output[use] === undefined) output[use] = output[name]!;
	}
	for (const [name, spec] of Object.entries(declared)) {
		const value = output[name];
		if (value === undefined) {
			if (spec.required === true) throw new TypeError(`Meter attribute ${name} is required.`);
			continue;
		}
		const fits = spec.type === 'integer'
			? typeof value === 'number' && Number.isSafeInteger(value)
			: spec.type === 'string'
			? typeof value === 'string'
			: typeof value === 'boolean';
		if (!fits) throw new TypeError(`Meter attribute ${name} must be ${spec.type}.`);
		if ((spec.cardinality ?? (spec.type === 'string' ? 'low' : 'high')) !== 'low') continue;
		const seen = memory.seen.get(name) ?? new Set();
		memory.seen.set(name, seen);
		if (seen.has(value)) continue;
		if (seen.size >= (spec.limit ?? 64)) {
			output[name] = overflow;
			warn(`cardinality:${name}`);
		} else seen.add(value);
	}
	for (const name of Object.keys(output)) {
		if (declared[name] === undefined) warn(`unknown:${name}`);
	}
	return { attributes: Object.keys(output).length === 0 ? undefined : output, warnings };
}

/**
 * Read the attributes of a stored reading with the current declaration: a value written under a deprecated name
 * is copied to its replacement when the replacement is missing. Unknown attributes are kept.
 */
export function read(declared: AttributeSchemaType, attributes: AttributeValues | undefined): AttributeValues {
	const output: Record<string, string | number | boolean> = { ...attributes };
	for (const [name, spec] of Object.entries(declared)) {
		const use = spec.deprecated?.use;
		if (use !== undefined && output[name] !== undefined && output[use] === undefined) output[use] = output[name]!;
	}
	return output;
}
