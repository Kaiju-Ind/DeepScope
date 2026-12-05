import { describe, it } from 'node:test';
import { expect } from '@std/expect';
import * as schema from '../mod.ts';
import * as contract from './mod.ts';

const preserve = { unknownKeys: 'preserve' } as const;

function doc(fields: schema.Shape, options: contract.ContractOptions = {}, version = 1) {
	return contract.define('example.page', version, schema.object(fields, preserve), options).describe();
}

function classes(before: contract.DocumentType, after: contract.DocumentType) {
	return contract.diff([before], [after]).map((change) => `${change.class} ${change.path} ${change.reason}`);
}

describe('contract.diff()', () => {
	const base = { url: schema.string(), depth: schema.number({ integer: true, minimum: 0, maximum: 10 }) };

	it('treats growth as compatible', () => {
		expect(classes(doc(base), doc({ ...base, note: schema.optional(schema.string()) }))).toEqual([
			'compatible /note field added',
		]);
		expect(classes(
			doc({ ...base, access: contract.open(['http']) }),
			doc({ ...base, access: contract.open(['http', 'browser']) }),
		)).toEqual(['compatible /access enum value browser added']);
		expect(classes(doc(base), doc({ ...base, depth: schema.number({ integer: true, minimum: 0, maximum: 20 }) })))
			.toEqual(['compatible /depth maximum 10 → 20']);
	});

	it('treats a new requirement, a narrower bound or a type change as breaking', () => {
		expect(classes(doc(base), doc({ ...base, title: schema.string() }))).toEqual([
			'breaking /title required field added',
		]);
		expect(classes(doc(base), doc({ ...base, depth: schema.number({ integer: true, minimum: 1, maximum: 10 }) })))
			.toEqual(['breaking /depth minimum 0 → 1']);
		expect(classes(doc(base), doc({ ...base, depth: schema.string() }))).toEqual([
			'breaking /depth type "integer" → "string"',
		]);
		expect(contract.breaking(contract.diff([doc(base)], [doc(base, {}, 2)]))).toHaveLength(1);
	});

	it('allows removing a field only while it is deprecated', () => {
		const withNote = { ...base, note: schema.optional(schema.string()) };
		expect(classes(doc(withNote), doc(base))).toEqual(['breaking /note field removed']);
		const marked = doc(withNote, { deprecated: [{ path: '/note', since: '1', until: '2027-01-01' }] });
		expect(classes(marked, doc(base))).toEqual(['compatible /note deprecated field removed']);
	});

	it('reads documents back from bundle files', async () => {
		const files = await contract.bundle([contract.define('example.page', 1, schema.object(base, preserve))], {
			source: { repository: 'r', package: 'p', version: '1' },
		});
		expect(contract.documents(files).map((document) => document.id)).toEqual(['example.page']);
		expect(contract.diff(contract.documents(files), [])).toEqual([
			{ id: 'example.page', class: 'breaking', path: '', reason: 'contract removed' },
		]);
		expect(() => contract.documents({})).toThrow(TypeError);
	});
});
