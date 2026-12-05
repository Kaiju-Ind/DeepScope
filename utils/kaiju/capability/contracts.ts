/**
 * Write the committed contract bundle of this package under `contracts/`, or check that it is current.
 *
 * ```sh
 * deno run --frozen --allow-read --allow-write contracts.ts          # write contracts/**
 * deno run --frozen --allow-read contracts.ts --check                # fail when a file is out of date
 * ```
 *
 * `contracts.test.ts` runs the same comparison and every fixture, so CI fails when a contract changes without a new
 * bundle. Rust reads these files through `kaiju-contract-gen`; it never runs TypeScript.
 *
 * @module
 */
import * as contract from '@kaiju-ind/schema/contract';
import { contracts } from './effect/contract.ts';

/** Where the bundle comes from, recorded in its index. */
export const source: contract.SourceType = {
	repository: 'Kaiju-Ind/Utils',
	package: '@kaiju-ind/capability',
	// Not the package version: a release bump would make the committed bundle stale. Each entry has its own version.
	version: 'workspace',
};

/** Every bundle file, by path relative to `contracts/`. */
export function files(): Promise<Readonly<Record<string, string>>> {
	return contract.bundle(contracts(), {
		source,
		area: (item) => item.id.startsWith('session.') ? 'session' : item.options.kind,
	});
}

if (import.meta.main) {
	const check = Deno.args.includes('--check');
	const root = new URL('./contracts/', import.meta.url);
	const stale: string[] = [];
	for (const [path, text] of Object.entries(await files())) {
		const target = new URL(path, root);
		const current = await Deno.readTextFile(target).catch(() => undefined);
		if (current === text) continue;
		if (check) stale.push(path);
		else {
			await Deno.mkdir(new URL('.', target), { recursive: true });
			await Deno.writeTextFile(target, text);
			console.log(`wrote contracts/${path}`);
		}
	}
	if (stale.length > 0) {
		console.error(`Out of date: ${stale.join(', ')}. Run: deno run --allow-read --allow-write contracts.ts`);
		Deno.exit(1);
	}
}
