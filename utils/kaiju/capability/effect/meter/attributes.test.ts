import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as context from '@kaiju-ind/context';
import * as effect from '@kaiju-ind/capability/effect';
import * as meter from './mod.ts';
import * as attribute from './attributes.ts';

const declared = {
	route: { type: 'string', limit: 2 },
	region: { type: 'string', required: true },
	operation: { type: 'string', cardinality: 'high' },
	proxyKind: { type: 'string' },
	proxy: { type: 'string', deprecated: { since: '2026-12', use: 'proxyKind' } },
} as const satisfies attribute.AttributeSchemaType;

describe('declared meter attributes', () => {
	it('keeps unknown attributes and warns once per name', () => {
		const memory = attribute.state();
		const first = attribute.apply(declared, { region: 'eu', newer: 'x' }, memory, 0);
		expect(first.attributes).toMatchObject({ newer: 'x' });
		expect(first.warnings).toEqual(['unknown:newer']);
		expect(attribute.apply(declared, { region: 'eu', newer: 'y' }, memory, 1).warnings).toEqual([]);
	});
	it('rejects a wrong type or a missing required attribute', () => {
		expect(() => attribute.apply(declared, { region: 3 }, attribute.state(), 0)).toThrow(TypeError);
		expect(() => attribute.apply(declared, {}, attribute.state(), 0)).toThrow(TypeError);
	});
	it('moves low-cardinality values over the hourly limit to "other", and resets each hour', () => {
		const memory = attribute.state();
		const route = (value: string, now = 0) => attribute.apply(declared, { region: 'eu', route: value }, memory, now);
		route('/a');
		route('/b');
		expect(route('/c').attributes!.route).toBe(attribute.overflow);
		expect(route('/a').attributes!.route).toBe('/a');
		expect(route('/c', 3_600_000).attributes!.route).toBe('/c');
	});
	it('never limits high-cardinality identifiers', () => {
		const memory = attribute.state();
		for (let index = 0; index < 200; index++) {
			expect(attribute.apply(declared, { region: 'eu', operation: `op-${index}` }, memory, 0).attributes!.operation)
				.toBe(`op-${index}`);
		}
	});
	it('writes a deprecated name under its replacement too, and reads old records the same way', () => {
		expect(attribute.apply(declared, { region: 'eu', proxy: 'residential' }, attribute.state(), 0).attributes)
			.toMatchObject({ proxy: 'residential', proxyKind: 'residential' });
		expect(attribute.read(declared, { proxy: 'datacenter' }).proxyKind).toBe('datacenter');
	});
	it('rejects a declaration that names an undeclared replacement', () => {
		expect(() =>
			meter.define({ id: 'bad', attributes: { a: { type: 'string', deprecated: { since: 'x', use: 'b' } } } })
		)
			.toThrow(TypeError);
	});
});

describe('recording with declared attributes', () => {
	it('records kept unknown attributes and reports the warning through telemetry', async () => {
		const notices: string[] = [];
		const Bytes = meter.define({ id: 'bytes.sent', unit: 'byte', value: 'integer', attributes: declared });
		await using owner = context.create({
			id: 'send',
			instrument: {
				async span(_name, _fields, callback) {
					return await callback({ fail() {} });
				},
				notice(name) {
					notices.push(name);
				},
				capture: () => undefined,
				async flush() {},
			},
		});
		const values: unknown[] = [];
		const ctx = effect.scope(owner, {
			effects: [meter.effect(Bytes)],
			emitter: {
				async emit(_ctx, occurrence) {
					values.push((occurrence.value as { attributes?: unknown }).attributes);
				},
			},
		});
		await meter.record(ctx, Bytes, 10, { key: 'one', attributes: { region: 'eu', extra: true } });
		expect(values[0]).toMatchObject({ region: 'eu', extra: true });
		expect(notices).toEqual(['meter.attribute.unknown']);
	});
});
