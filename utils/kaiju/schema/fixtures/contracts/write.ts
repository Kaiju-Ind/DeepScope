/** Write the committed example bundle. Run: `deno run --allow-write=. write.ts` from this folder. @module */
import { mkdir, writeFile } from 'node:fs/promises';
import * as contract from '../../contract/mod.ts';
import { contracts, source } from './example.ts';

/** Write `bundle/` next to this file. */
export async function write(): Promise<void> {
	const root = new URL('./bundle/', import.meta.url);
	for (const [file, text] of Object.entries(await contract.bundle(contracts, { source }))) {
		const target = new URL(file, root);
		await mkdir(new URL('.', target), { recursive: true });
		await writeFile(target, text);
	}
}

if (import.meta.main) await write();
