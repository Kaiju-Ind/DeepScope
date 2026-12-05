import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('ships the original Kaiju Utils MIT notice as a public asset', () => {
	const source = new URL('../../../../../utils/LICENSE', import.meta.url);
	const shipped = new URL('../../../public/licenses/kaiju-utils.txt', import.meta.url);
	expect(readFileSync(shipped)).toEqual(readFileSync(source));
});
