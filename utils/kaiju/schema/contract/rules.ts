/**
 * Standard named rules for portable contracts.
 *
 * Each rule is a TypeScript reader and a name. Other languages implement the same rule by name: the Rust crate
 * `kaiju-contract` has one function per rule, and both sides run the shared fixtures in `fixtures/rules.ts`.
 *
 * | Rule | Reader | What it checks |
 * | --- | --- | --- |
 * | `rfc3339-instant` | `instant()` | RFC 3339 date-time with seconds and an offset, a real calendar day; keeps the caller's text |
 * | `decimal-string` | `decimal()` | base-10 text, optional sign and fraction, at most `scale` fraction digits |
 * | `safe-integer` | `schema.number({ integer: true })` | an integer between -(2^53 - 1) and 2^53 - 1 |
 * | `length` | `text()` | string length in code points (the default) or UTF-16 code units |
 * | `json` | `json()` | a JSON value within depth, node and string limits |
 * | `open` | `open()` | any string; the known values are listed for generated code |
 * | `default` | `schema.defaults(x, constant)` | a constant that fills an absent field |
 *
 * @module
 */
import * as author from '../author.ts';
import type { JsonReader } from '../validation.ts';
import type * as jsonValues from '@kaiju-ind/collection/record/json';

/** RFC 3339 date-time with seconds and an explicit offset. Leap seconds are not accepted. */
const instantPattern =
	/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u;

/** Days in each month of a non-leap year. */
const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Check that an RFC 3339 text names a real calendar day.
 *
 * The pattern already bounds hours, minutes, seconds and the offset. This adds the month range and the day of
 * month, with Gregorian leap years. It is the TypeScript side of the `rfc3339-instant` rule; Rust implements the
 * same function.
 */
export function isInstant(value: string): boolean {
	const match = instantPattern.exec(value);
	if (match === null) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1) return false;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	return day <= (month === 2 && leap ? 29 : days[month - 1]!);
}

/**
 * An RFC 3339 date-time with seconds and an explicit offset, kept as the caller wrote it.
 *
 * The text is not converted, so the caller's precision and offset survive a round trip.
 *
 * @example
 * ```ts
 * import * as contract from '@kaiju-ind/schema/contract';
 * contract.instant().parse('2026-11-30T12:00:00.5+02:00'); // '2026-11-30T12:00:00.5+02:00'
 * ```
 */
export function instant(): JsonReader<string, string> {
	return author.named(
		author.string({ pattern: instantPattern }),
		'rfc3339-instant',
		isInstant,
		'Expected an RFC 3339 date-time with seconds and an offset.',
		{ format: 'date-time' },
	);
}

/** Options of `decimal()`. */
export interface DecimalOptions {
	/** Largest number of fraction digits. Omit for any number. */
	readonly scale?: number;
	/** Whether a leading `-` is allowed. Default `true`. */
	readonly signed?: boolean;
}

/**
 * A base-10 number written as text, for exact values that a JSON number cannot hold.
 *
 * @throws {TypeError} When `scale` is not a non-negative safe integer.
 */
export function decimal(options: DecimalOptions = {}): JsonReader<string, string> {
	const { scale, signed = true } = options;
	if (scale !== undefined && (!Number.isSafeInteger(scale) || scale < 0)) {
		throw new TypeError('scale must be a non-negative safe integer.');
	}
	const fraction = scale === undefined ? '(?:\\.\\d+)?' : scale === 0 ? '' : `(?:\\.\\d{1,${scale}})?`;
	const pattern = new RegExp(`^${signed ? '-?' : ''}(?:0|[1-9]\\d*)${fraction}$`, 'u');
	return author.named(
		author.string({ pattern }),
		'decimal-string',
		() => true,
		'Expected a base-10 decimal.',
		{ 'x-kaiju-decimal': { ...(scale === undefined ? {} : { scale }), signed } },
	);
}

/** Options of `text()`. */
export interface TextOptions {
	/** Fewest units. */
	readonly minLength?: number;
	/** Most units. */
	readonly maxLength?: number;
	/**
	 * What a unit is. `codepoint` (default) counts Unicode code points, as `schema.string()` and JSON Schema do.
	 * `utf16` counts UTF-16 code units, as JavaScript `length` does: a character outside the Basic Multilingual
	 * Plane counts as 2.
	 */
	readonly unit?: 'codepoint' | 'utf16';
}

/**
 * A string with a length bound in an explicit unit.
 *
 * @throws {TypeError} When a bound is not a non-negative safe integer.
 * @throws {RangeError} When `minLength` exceeds `maxLength`.
 */
export function text(options: TextOptions = {}): JsonReader<string, string> {
	const { minLength, maxLength, unit = 'codepoint' } = options;
	for (const [name, bound] of [['minLength', minLength], ['maxLength', maxLength]] as const) {
		if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0)) {
			throw new TypeError(`${name} must be a non-negative safe integer.`);
		}
	}
	if (minLength !== undefined && maxLength !== undefined && minLength > maxLength) {
		throw new RangeError('minLength exceeds maxLength.');
	}
	if (unit !== 'codepoint' && unit !== 'utf16') throw new TypeError('unit must be codepoint or utf16.');
	const size = (value: string) => unit === 'utf16' ? value.length : [...value].length;
	return author.named(
		author.string(),
		'length',
		(value) =>
			(minLength === undefined || size(value) >= minLength) && (maxLength === undefined || size(value) <= maxLength),
		`Expected a length in ${unit === 'utf16' ? 'UTF-16 code units' : 'code points'} within the declared bounds.`,
		{
			'x-kaiju-length': {
				unit,
				...(minLength === undefined ? {} : { minimum: minLength }),
				...(maxLength === undefined ? {} : { maximum: maxLength }),
			},
		},
	);
}

/**
 * A JSON value within limits. Unlike `schema.unknown()`, it admits only JSON data, so another language can read
 * the same set.
 */
export function json(options: jsonValues.Options = {}): JsonReader<jsonValues.Value, jsonValues.Value> {
	return author.json(options);
}

/**
 * An enum that newer writers may extend.
 *
 * Any string is accepted, so an older reader keeps a value it does not know instead of failing. The known values
 * are listed for generated code: Rust gets an enum with an `Other(String)` case. Use `schema.oneOf()` only for a
 * set that can never grow.
 *
 * @example
 * ```ts
 * import * as contract from '@kaiju-ind/schema/contract';
 * const Access = contract.open(['http', 'browser']);
 * Access.parse('browser'); // 'browser'
 * Access.parse('pdf');     // 'pdf': a value a newer writer added
 * ```
 * @throws {TypeError} When the list is empty or has a value that is not a non-empty string.
 */
export function open<const Values extends readonly [string, ...string[]]>(
	values: Values,
): JsonReader<Values[number] | (string & Record<never, never>), string> {
	const known = [...new Set(values)];
	if (known.length === 0 || known.some((value) => typeof value !== 'string' || value === '')) {
		throw new TypeError('open requires non-empty string values.');
	}
	return author.named(author.string(), 'open', () => true, 'Expected a string.', {
		'x-kaiju-known': known,
	}) as JsonReader<Values[number] | (string & Record<never, never>), string>;
}

/** Every standard rule name, for generators and checks. */
export const names: readonly string[] = Object.freeze([
	'default',
	'decimal-string',
	'json',
	'length',
	'open',
	'rfc3339-instant',
	'safe-integer',
]);
