/**
 * Exact meter values.
 *
 * A meter declares how its readings are written. Billing and audit need exact counts and exact decimals, so a
 * JavaScript `number` is not always enough: it loses integers above 2^53 and most decimal fractions.
 *
 * | Kind | Accepted input | Wire form | Read back as |
 * | --- | --- | --- | --- |
 * | `number` | finite `number` | JSON number | `number` |
 * | `integer` | safe integer `number`, `bigint`, base-10 integer string | number when safe, else string | `bigint` |
 * | `decimal` | base-10 decimal string, `bigint`, safe integer `number` | string | `string` |
 *
 * `number` is the kind of every meter defined before kinds existed, so old readings keep their meaning.
 *
 * ```text
 *  record(ctx, Bytes, 18446744073709551615n)
 *        │ normalize('integer')
 *        ▼
 *  { value: "18446744073709551615" }   ← wire form, exact
 *        │ integer(reading.value)
 *        ▼
 *  18446744073709551615n               ← reader gets a bigint
 * ```
 *
 * @module
 */

/** How a meter writes its readings. */
export type MeterValueKind = 'number' | 'integer' | 'decimal';

/** A value as it travels in a reading: a JSON number or a base-10 string. */
export type MeterValueType = number | string;

/** A value accepted by `record()` before normalization. */
export type MeterValueInput = number | bigint | string;

/** Largest number of significant decimal digits a `decimal` value may carry. */
export const maximumDigits = 38;

const integerText = /^-?(?:0|[1-9]\d*)$/u;
const decimalText = /^-?(?:0|[1-9]\d*)(?:\.(\d+))?$/u;

/**
 * Convert an authored value to its exact wire form for one meter kind.
 *
 * @param kind The meter's value kind.
 * @param value The value the caller measured.
 * @param scale Largest number of fraction digits allowed for `decimal`. Ignored for other kinds.
 * @returns The JSON-safe value that the reading stores.
 * @throws {RangeError} When the value cannot be represented exactly in this kind.
 *
 * @example
 * ```ts
 * import { normalize } from '@kaiju-ind/capability/effect/meter';
 * console.log(normalize('integer', 2n ** 64n)); // "18446744073709551616"
 * console.log(normalize('integer', 42)); // 42
 * console.log(normalize('decimal', '0.25', 4)); // "0.25"
 * ```
 */
export function normalize(kind: MeterValueKind, value: MeterValueInput, scale?: number): MeterValueType {
	switch (kind) {
		case 'number':
			if (typeof value !== 'number' || !Number.isFinite(value)) {
				throw new RangeError('A number meter needs a finite number.');
			}
			return value;
		case 'integer': {
			const exact = toInteger(value);
			return exact >= BigInt(Number.MIN_SAFE_INTEGER) && exact <= BigInt(Number.MAX_SAFE_INTEGER)
				? Number(exact)
				: exact.toString();
		}
		case 'decimal':
			return toDecimal(value, scale);
	}
}

/**
 * Check a stored or received value against a meter kind without changing it.
 *
 * Readers use this to decide whether a reading is valid for the meter they know. It accepts every form that
 * `normalize` can produce, plus an integer string inside the safe range, which older writers may send.
 */
export function check(kind: MeterValueKind, value: unknown, scale?: number): value is MeterValueType {
	try {
		if (kind === 'number') return typeof value === 'number' && Number.isFinite(value);
		if (typeof value !== 'number' && typeof value !== 'string') return false;
		normalize(kind, value, scale);
		return true;
	} catch {
		return false;
	}
}

/**
 * Read an `integer` meter value as an exact `bigint`.
 *
 * @throws {RangeError} When the value is not an exact integer.
 */
export function integer(value: MeterValueType): bigint {
	return toInteger(value);
}

/**
 * Read a `decimal` meter value as its canonical base-10 string.
 *
 * @throws {RangeError} When the value is not an exact decimal.
 */
export function decimal(value: MeterValueType, scale?: number): string {
	return toDecimal(value, scale);
}

function toInteger(value: MeterValueInput): bigint {
	if (typeof value === 'bigint') return value;
	if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) throw new RangeError('An integer meter needs a safe integer number.');
		return BigInt(value);
	}
	if (!integerText.test(value)) throw new RangeError('An integer meter needs a base-10 integer string.');
	return BigInt(value);
}

function toDecimal(value: MeterValueInput, scale: number | undefined): string {
	let text: string;
	if (typeof value === 'bigint') text = value.toString();
	else if (typeof value === 'number') {
		if (!Number.isSafeInteger(value)) {
			throw new RangeError('A decimal meter needs a string for fractions; numbers must be safe integers.');
		}
		text = String(value);
	} else text = value;
	const match = decimalText.exec(text);
	if (match === null) throw new RangeError('A decimal meter needs a base-10 decimal string.');
	const fraction = match[1] ?? '';
	if (scale !== undefined && fraction.length > scale) {
		throw new RangeError(`A decimal meter allows at most ${scale} fraction digits.`);
	}
	const digits = text.replace(/^-/u, '').replace('.', '').replace(/^0+(?=\d)/u, '');
	if (digits.length > maximumDigits) {
		throw new RangeError(`A decimal meter allows at most ${maximumDigits} digits.`);
	}
	return text;
}
