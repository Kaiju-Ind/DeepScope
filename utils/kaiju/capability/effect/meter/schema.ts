/** Owned validation, inference and Standard JSON Schema projection for meter values. @module */
import * as schema from '@kaiju-ind/schema';
import * as contract from '@kaiju-ind/schema/contract';
import { check, type MeterValueKind, type MeterValueType } from './value.ts';

/**
 * A reading keeps its original RFC 3339 spelling and fractional precision. The lexical profile requires seconds and
 * an explicit offset, and the named `rfc3339-instant` rule checks the calendar, so TypeScript and Rust readers agree.
 * Leap-second spellings remain unsupported, matching the epoch-time contract.
 */
const TimestampSchema: schema.JsonReader<string, string> = contract.instant();

/**
 * A reading value as it travels: a JSON number, or a base-10 string for exact integers above 2^53 and for
 * decimals. A reader that knows the meter checks the kind with `readingSchema()`.
 */
const ValueSchema: schema.JsonReader<MeterValueType, MeterValueType> = schema.union([
	schema.number(),
	schema.string({ pattern: /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u }),
]);

/** Optional scalar dimensions on one reading. */
const AttributesSchema = schema.optional(schema.record(
	schema.string(),
	schema.union([
		schema.string(),
		schema.number(),
		schema.boolean(),
	]),
));

/** One contract supplies runtime validation, TypeScript inference and portable JSON Schema. */
export const MeterReadingSchema: schema.ObjectReader<
	{
		readonly value: schema.JsonReader<MeterValueType, MeterValueType>;
		readonly at: schema.JsonReader<string, string>;
		readonly attributes: schema.JsonReader<
			Partial<Record<string, string | number | boolean>> | undefined,
			Partial<Record<string, string | number | boolean>> | undefined
		>;
	},
	'reject'
> = schema.object({
	/** A JSON number, or a base-10 string when the meter's kind needs exact text. */
	value: ValueSchema,
	/** Observation instant with an explicit offset; original fractional text remains unchanged. */
	at: TimestampSchema,
	attributes: AttributesSchema,
});

/** Application value accepted for a measured effect. */
export type MeterReadingType = schema.Output<typeof MeterReadingSchema>;

/**
 * Reading schema for one meter kind. `define()` uses it, so a reading that does not fit the meter's kind fails
 * before it reaches a recipient.
 *
 * @param kind The meter's value kind. `number` keeps the original contract.
 * @param scale Largest number of fraction digits for `decimal`.
 */
export function readingSchema(kind: MeterValueKind, scale?: number): typeof MeterReadingSchema {
	if (kind === 'number') return MeterReadingSchema;
	const message = kind === 'integer'
		? 'Meter value must be an exact integer: a safe integer number or a base-10 integer string.'
		: `Meter value must be an exact decimal string${
			scale === undefined ? '' : ` with at most ${scale} fraction digits`
		}.`;
	return schema.object({
		value: schema.refine(ValueSchema, (value) => check(kind, value, scale), message),
		at: TimestampSchema,
		attributes: AttributesSchema,
	}) as typeof MeterReadingSchema;
}
