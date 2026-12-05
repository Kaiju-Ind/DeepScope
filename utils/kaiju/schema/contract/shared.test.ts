import { describe, it } from 'node:test';
import { readdir, readFile } from 'node:fs/promises';
import { expect } from '@std/expect';
import * as schema from '../mod.ts';
import * as contract from './mod.ts';
import { contracts, source } from '../fixtures/contracts/example.ts';

const root = new URL('../fixtures/contracts/', import.meta.url);

interface RuleCases {
	readonly instant: readonly { input: string; valid: boolean }[];
	readonly decimal: readonly { input: string; scale?: number; signed?: boolean; valid: boolean }[];
	readonly length: readonly { input: string; unit: 'codepoint' | 'utf16'; length: number }[];
	readonly json: readonly {
		input: unknown;
		maximumDepth?: number;
		maximumNodes?: number;
		maximumStringCodeUnits?: number;
		valid: boolean;
	}[];
}

/** Whether a reader accepts a value. */
function ok(reader: schema.Reader<unknown>, value: unknown): boolean {
	return schema.is(reader) && !('issues' in (reader['~standard'].validate(value) as object));
}

async function committed(): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	const walk = async (folder: URL, prefix: string) => {
		for (const entry of await readdir(folder, { withFileTypes: true })) {
			if (entry.isDirectory()) await walk(new URL(`${entry.name}/`, folder), `${prefix}${entry.name}/`);
			else files[`${prefix}${entry.name}`] = await readFile(new URL(entry.name, folder), 'utf8');
		}
	};
	await walk(new URL('bundle/', root), '');
	return files;
}

describe('shared contract fixtures', () => {
	it('agrees with the shared rule cases', async () => {
		const cases = JSON.parse(await readFile(new URL('rules.json', root), 'utf8')) as RuleCases;
		for (const { input, valid } of cases.instant) expect([input, contract.isInstant(input)]).toEqual([input, valid]);
		for (const { input, valid, ...options } of cases.decimal) {
			expect([input, ok(contract.decimal(options), input)]).toEqual([input, valid]);
		}
		for (const { input, unit, length } of cases.length) {
			expect([input, unit, ok(contract.text({ minLength: length, maxLength: length, unit }), input)]).toEqual([
				input,
				unit,
				true,
			]);
		}
		for (const { input, valid, ...limits } of cases.json) {
			expect([input, ok(contract.json(limits), input)]).toEqual([input, valid]);
		}
	});

	it('keeps the committed example bundle current', async () => {
		// Regenerate: deno eval "import { write } from './packages/schema/fixtures/contracts/write.ts'; await write()"
		expect(contract.stale(await contract.bundle(contracts, { source }), await committed())).toEqual([]);
	});

	it('passes every example fixture in TypeScript', async () => {
		for (const definition of contracts) {
			expect([definition.id, await contract.verify(definition)]).toEqual([definition.id, []]);
		}
	});
});
