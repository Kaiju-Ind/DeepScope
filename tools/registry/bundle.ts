import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rolldown } from 'rolldown';


/** Load a TypeScript catalog through a disposable native bundle and remove its temporary files after the module is evaluated. */
export async function bundle<T>(input: string, alias: Record<string, string>, exportsSource: (input: string) => string): Promise<T> {
	const dir = await mkdtemp(join(tmpdir(), 'registry-diff-'));
	try {
		const entry = join(dir, 'entry.ts');
		await writeFile(entry, exportsSource(input));
		const build = await rolldown({ input: entry, platform: 'node', logLevel: 'silent', tsconfig: false, resolve: { alias } });
		const { output } = await build.generate({ format: 'esm' });
		await build.close();
		const file = join(dir, 'bundle.mjs');
		const chunk = output.find((entry) => entry.type === 'chunk');
		if (!chunk) throw new Error('Catalog bundle emitted no JavaScript chunk.');
		await writeFile(file, chunk.code);
		return await import(pathToFileURL(file).href);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
