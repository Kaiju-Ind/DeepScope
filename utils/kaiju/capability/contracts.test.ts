import { describe, it } from 'node:test';
import { readFileSync } from 'node:fs';
import { expect } from '@std/expect';
import * as contract from '@kaiju-ind/schema/contract';
import { files } from './contracts.ts';

function committed(expected: Readonly<Record<string, string>>): Record<string, string> {
	const result: Record<string, string> = {};
	for (const file of Object.keys(expected)) {
		try {
			result[file] = readFileSync(new URL(`./contracts/${file}`, import.meta.url), 'utf8');
		} catch {
			// A missing file is reported by stale().
		}
	}
	return result;
}

describe('committed contract bundle', () => {
	it('matches effect/contract.ts; write it again with contracts.ts when this fails', async () => {
		const expected = await files();
		expect(contract.stale(expected, committed(expected))).toEqual([]);
	});

	it('records a digest for every contract file', async () => {
		const index = JSON.parse((await files())['index.json']!) as contract.IndexType;
		for (const entry of index.entries) {
			expect(entry.digest).toBe(await contract.digest(committed({ [entry.file]: '' })[entry.file]!));
		}
	});
});
