import { describe, expect, it } from 'vitest';

describe('native Temporal adapter', () => {
	it('re-exports the host Temporal so temporal.ts selects it without the polyfill', async () => {
		const { Temporal } = await import('../../lib/browser/native-temporal.ts');
		expect(Temporal).toBe(globalThis.Temporal);
		const { temporal } = await import('@utils/duration/temporal');
		expect(temporal).toBe(globalThis.Temporal);
	});
});
