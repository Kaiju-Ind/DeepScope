import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as schema from '../mod.ts';
import * as contract from './mod.ts';

const preserve = { unknownKeys: 'preserve' } as const;
const source = { repository: 'example/repo', package: '@example/pkg', version: '1.0.0' };

const Reading = contract.define(
	'example.reading',
	1,
	schema.object({
		at: contract.instant(),
		access: contract.open(['http', 'browser']),
		host: schema.optional(schema.object({ name: schema.string() }, preserve)),
		borrows: schema.defaults(schema.number({ integer: true, minimum: 1 }), 1),
	}, preserve),
	{
		fixtures: {
			accept: [{
				input: { at: '2026-11-30T12:00:00Z', access: 'http', host: { name: 'a' } },
				normalized: { at: '2026-11-30T12:00:00Z', access: 'http', host: { name: 'a' }, borrows: 1 },
			}],
			reject: [{ input: { at: '2026-02-30T00:00:00Z', access: 'http' } }],
		},
	},
);

describe('bundles and fixtures', () => {
	it('derives a newer-writer case with an unknown field at every object and an unknown enum value', () => {
		const { derived } = contract.cases(Reading);
		expect(derived).toEqual([{
			input: {
				at: '2026-11-30T12:00:00Z',
				access: 'kaiju-newer-value',
				host: { name: 'a', kaijuNewer: { added: true } },
				kaijuNewer: { added: true },
			},
			normalized: {
				at: '2026-11-30T12:00:00Z',
				access: 'kaiju-newer-value',
				host: { name: 'a', kaijuNewer: { added: true } },
				borrows: 1,
				kaijuNewer: { added: true },
			},
			note: 'newer writer of accept[0]',
		}]);
	});

	it('passes every fixture through a preserving TypeScript reader', async () => {
		expect(await contract.verify(Reading)).toEqual([]);
	});

	it('reports a reader that strips what a newer writer added', async () => {
		const Stripping = contract.define(
			'example.stripping',
			1,
			schema.object({ id: schema.string() }, { unknownKeys: 'strip' }),
			{
				profile: 'typescript',
				fixtures: { accept: [{ input: { id: 'a' } }], reject: [{ input: { id: 'a' } }] },
			},
		);
		const failures = await contract.verify(Stripping);
		expect(failures.map((failure) => failure.list)).toEqual(['derived', 'reject']);
	});

	it('writes a digested index and one file per contract, and finds stale files', async () => {
		const files = await contract.bundle([Reading], { source });
		expect(Object.keys(files).sort()).toEqual(['data/example.reading.json', 'index.json']);
		const index = JSON.parse(files['index.json']!) as contract.IndexType;
		expect(index).toMatchObject({ format: 'kaiju.contract.bundle.v1', dialect: 'draft-2020-12', source });
		expect(index.entries[0]).toMatchObject({ id: 'example.reading', file: 'data/example.reading.json' });
		expect(index.entries[0]!.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
		expect(index.entries[0]!.digest).toBe(await contract.digest(files['data/example.reading.json']!));
		expect(index.digest).toBe(await contract.digest(contract.canonical(index.entries)));
		expect(contract.stale(files, files)).toEqual([]);
		expect(contract.stale(files, { ...files, 'index.json': '{}', 'old.json': '' })).toEqual([
			{ file: 'index.json', state: 'changed' },
			{ file: 'old.json', state: 'extra' },
		]);
		expect(contract.canonical({ b: 1, a: [2, { d: 1, c: 0 }] })).toBe('{"a":[2,{"c":0,"d":1}],"b":1}');
		await expect(contract.bundle([Reading, Reading], { source })).rejects.toThrow('Duplicate');
	});
});
