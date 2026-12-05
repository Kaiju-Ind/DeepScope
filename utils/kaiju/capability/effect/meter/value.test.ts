import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as context from '@kaiju-ind/context';
import * as effect from '@kaiju-ind/capability/effect';
import * as meter from './mod.ts';
import { check, decimal, integer, normalize } from './value.ts';
import { MeterReadingSchema, readingSchema } from './schema.ts';
import { readFileSync } from 'node:fs';

// Fixtures are read as files: test code may only import public package entries.
const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));
const first = load('readings-1.json') as { readings: { value: number; at: string }[] };
const second = load('readings-2.json') as {
	readings: { kind: 'integer' | 'decimal'; scale?: number; value: number | string; at: string }[];
};

describe('meter value kinds', () => {
	it('keeps integers above 2^53 exact as strings and small ones as numbers', () => {
		expect(normalize('integer', 2n ** 53n + 1n)).toBe('9007199254740993');
		expect(normalize('integer', '9007199254740993')).toBe('9007199254740993');
		expect(normalize('integer', '42')).toBe(42);
		expect(normalize('integer', 42n)).toBe(42);
		expect(integer('9007199254740993')).toBe(2n ** 53n + 1n);
	});
	it('rejects values an integer meter cannot store exactly', () => {
		for (const value of [1.5, 2 ** 53 + 2, Number.NaN, '1.0', '01', ' 1', '1e3']) {
			expect(() => normalize('integer', value)).toThrow(RangeError);
		}
	});
	it('stores decimals as text and enforces scale and digit limits', () => {
		expect(normalize('decimal', '0.25', 4)).toBe('0.25');
		expect(normalize('decimal', 7)).toBe('7');
		expect(decimal('-12.5')).toBe('-12.5');
		expect(() => normalize('decimal', '0.12345', 4)).toThrow(RangeError);
		expect(() => normalize('decimal', 0.1)).toThrow(RangeError);
		expect(() => normalize('decimal', '1'.repeat(39))).toThrow(RangeError);
		expect(normalize('decimal', '1'.repeat(38))).toBe('1'.repeat(38));
	});
	it('keeps the original number kind for meters defined without a kind', () => {
		expect(normalize('number', 0.5)).toBe(0.5);
		expect(() => normalize('number', '1')).toThrow(RangeError);
		expect(meter.define({ id: 'old.meter' }).value).toBe('number');
	});
});

describe('stored readings', () => {
	it('decodes readings written before value kinds existed', () => {
		for (const reading of first.readings) {
			expect(MeterReadingSchema.parse(reading).value).toBe(reading.value);
		}
	});
	it('decodes integer and decimal readings with the schema of their kind', () => {
		for (const { kind, scale, ...reading } of second.readings) {
			const parsed = readingSchema(kind as 'integer' | 'decimal', scale).parse(reading);
			expect(check(kind as 'integer' | 'decimal', parsed.value, scale)).toBe(true);
		}
	});
	it('rejects a reading whose value does not fit the meter kind', () => {
		expect(() => readingSchema('integer').parse({ value: 1.5, at: '2026-11-30T08:00:00Z' })).toThrow();
		expect(() => readingSchema('decimal', 2).parse({ value: '1.234', at: '2026-11-30T08:00:00Z' })).toThrow();
	});
});

describe('recording exact values', () => {
	it('records a bigint byte count as an exact reading', async () => {
		const Bytes = meter.define({ id: 'download.bytes', unit: 'byte', aggregation: 'sum', value: 'integer' });
		await using owner = context.create({ id: 'download' });
		const seen: unknown[] = [];
		const ctx = effect.scope(owner, {
			effects: [meter.effect(Bytes)],
			emitter: {
				async emit(_ctx, occurrence) {
					seen.push((occurrence.value as { value: unknown }).value);
				},
			},
		});
		await meter.record(ctx, Bytes, 2n ** 64n, { key: 'download:big' });
		await meter.record(ctx, Bytes, 2048, { key: 'download:small' });
		expect(seen).toEqual(['18446744073709551616', 2048]);
	});
	it('refuses a scale on a meter that is not decimal', () => {
		expect(() => meter.define({ id: 'bad.scale', value: 'integer', scale: 2 })).toThrow(TypeError);
	});
});
