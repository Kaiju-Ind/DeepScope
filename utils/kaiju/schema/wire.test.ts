import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as schema from './mod.ts';
import * as wire from './wire.ts';
import { revisions } from './fixtures/revisions/example.page.ts';

const first = revisions[1];
const second = revisions[2];
const third = revisions[3];

// Revision 3 is written by a newer program than this test's reader, which only knows revisions 1 and 2.
const Page = wire.versioned('example.page', [
	{ revision: 1, schema: wire.object({ url: schema.string() }) },
	{
		revision: 2,
		schema: wire.track({
			url: schema.string(),
			depth: schema.number({ integer: true, minimum: 0 }),
			link: wire.deprecated(schema.optional(schema.string()), { since: '2026-12', use: 'url' }),
		}),
		up: (page: { url: string }) => ({ ...page, depth: 0 }),
	},
]);

describe('wire objects', () => {
	it('keep fields a newer writer added instead of failing', () => {
		const Reader = wire.object({ id: schema.string() });
		const value = Reader.parse({ id: 'a', addedLater: 1 }) as Record<string, unknown>;
		expect(value.id).toBe('a');
		expect(value.addedLater).toBe(1);
	});
	it('still check the fields they declare', () => {
		expect(() => wire.object({ id: schema.string() }).parse({ id: 1 })).toThrow();
	});
});

describe('versioned contracts', () => {
	it('read every published fixture with the latest reader', () => {
		for (const fixture of [first, second, third]) {
			const page = Page.parse(fixture);
			expect(typeof page.url).toBe('string');
			expect(Number.isInteger(page.depth)).toBe(true);
		}
	});
	it('migrate an old revision through each up() step', () => {
		expect(Page.parse(first).depth).toBe(0);
	});
	it('read a newer revision with the latest schema by default, keeping unknown fields', () => {
		const page = Page.parse(third) as Record<string, unknown>;
		expect(page.addedLater).toBe(true);
	});
	it('reject a newer revision when asked to', () => {
		const Strict = wire.versioned('example.strict', [{ revision: 1, schema: wire.object({ url: schema.string() }) }], {
			forward: 'reject',
		});
		expect(() => Strict.parse({ revision: 2, url: 'x' })).toThrow(wire.RevisionError);
	});
	it('write the latest revision and leave deprecated fields out', () => {
		const encoded = Page.encode(Page.parse(second));
		expect(encoded.revision).toBe(2);
		expect('link' in encoded).toBe(false);
	});
	it('refuse revision lists with gaps or missing up() steps', () => {
		const one = { revision: 1, schema: wire.object({}) };
		expect(() => wire.versioned('gap', [one, { revision: 3, schema: wire.object({}), up: (v: unknown) => v }])).toThrow(
			TypeError,
		);
		expect(() => wire.versioned('no-up', [one, { revision: 2, schema: wire.object({}) }])).toThrow(TypeError);
	});
	it('export one JSON Schema per revision', () => {
		const exported = Page.jsonSchema();
		expect(exported.map((entry) => entry.revision)).toEqual([1, 2]);
		expect(exported[0]!.schema.additionalProperties).toBe(true);
	});
});
