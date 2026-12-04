import { expect, it, vi } from 'vitest';
import { runScenarios } from './scenarios.mjs';

vi.mock('node:timers/promises', () => ({ setTimeout: async () => undefined }));

it('closes the page panel after its background query shifts focus to the control page', async () => {
	let selected = 'control';
	const closed: string[] = [];
	const record = vi.fn();
	const session = {
		async switchTo(handle: string) { selected = handle; },
		async exec() { return 'WordPress'; },
		async close() { closed.push(selected); },
	};
	const harness = {
		tabState: async () => {
			selected = 'control';
			return { events: [] };
		},
		record,
	};
	const scenario = runScenarios(session, harness, {
		want: (name: string) => name === 'panel-page',
		wpTab: { id: 42, windowId: 1 },
		hooks: {
			openExtensionTab: async () => 'panel',
			ensureControl: async () => { selected = 'control'; },
		},
	});

	await scenario;
	expect(record).toHaveBeenCalledWith('full-page-panel', true, expect.anything());
	expect(closed).toEqual(['panel']);
	expect(selected).toBe('control');
});
